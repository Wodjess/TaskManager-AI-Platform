from __future__ import annotations

import asyncio
import html
import json
import logging
import re
import uuid
from datetime import date
from datetime import datetime
from typing import Any

from telegram import Update, InlineKeyboardButton, InlineKeyboardMarkup, CallbackQuery
from telegram.helpers import escape_markdown
from telegram.ext import ContextTypes

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.telegram_user import TelegramUser
from app.db.models.profile import Profile
from app.db.session import SessionLocal as async_session_maker
from app.services.ai_client import AIClient
from app.services import tasks as tasks_service
from app.api.v1.routers.edge_creation_space import (
    _execute_list_employees as edge_list_employees,
    _execute_get_employee_tasks as edge_get_employee_tasks,
    _execute_list_repos as edge_list_repos,
    _execute_get_employee_commits as edge_get_employee_commits,
    _execute_search_code as edge_search_code,
    _execute_get_file_content as edge_get_file_content,
    _execute_list_repo_files as edge_list_repo_files,
    _execute_search_old_tasks as edge_search_old_tasks,
)
from app.telegram.progress import ToolUsageEntry, edit_progress_message, typing_loop

import httpx

ACTION_KEY = "creation_space"
MAX_TOKENS = 8000
MAX_TOOL_ITERATIONS = 30
MAX_FILE_CONTENT_CHARS = 8000
MAX_CONTEXT_CHARS = 10_000

_pending_confirmations: dict[str, dict[str, Any]] = {}
_uploaded_files: dict[int, list[dict[str, Any]]] = {}
_chat_history: dict[int, list[dict[str, str]]] = {}
_chat_memory: dict[int, list[dict[str, Any]]] = {}

logger = logging.getLogger(__name__)

TOOL_LABELS = {
    "list_employees": "Поиск сотрудников",
    "get_employee_tasks": "Получение задач сотрудника",
    "list_repos": "Список репозиториев",
    "get_employee_commits": "История коммитов",
    "search_code": "Поиск по коду",
    "get_file_content": "Получение содержимого файла",
    "list_repo_files": "Структура репозитория",
    "create_task": "Создание задачи",
    "search_documentation": "Поиск по документации",
    "search_old_tasks": "Поиск по завершённым задачам",
    "web_search": "Поиск в интернете",
    "save_to_memory": "Сохранение в память",
    "view_user_files": "Просмотр файлов пользователя",
}

def _ensure_reasoning_content(
    messages: list[dict],
    provider: str,
    model_name: str,
) -> None:
    if provider != "deepseek" or model_name != "deepseek-reasoner":
        return
    for msg in messages:
        if msg.get("role") == "assistant" and "reasoning_content" not in msg:
            msg["reasoning_content"] = ""

LIST_EMPLOYEES_TOOL = {
    "type": "function",
    "function": {
        "name": "list_employees",
        "description": "Получить список сотрудников (исключая администраторов) с их должностями, git_username и количеством открытых задач",
        "parameters": {"type": "object", "properties": {}, "required": []},
    },
}

GET_EMPLOYEE_TASKS_TOOL = {
    "type": "function",
    "function": {
        "name": "get_employee_tasks",
        "description": "Получить задачи конкретного сотрудника для понимания его загрузки и стиля задач",
        "parameters": {
            "type": "object",
            "properties": {
                "user_id": {"type": "string", "description": "UUID сотрудника"},
                "status": {"type": "string", "enum": ["pending", "in_progress", "completed", "all"], "default": "all"},
                "limit": {"type": "integer", "default": 10},
            },
            "required": ["user_id"],
        },
    },
}

LIST_REPOS_TOOL = {
    "type": "function",
    "function": {
        "name": "list_repos",
        "description": "Получить список всех доступных репозиториев для workspace. ВЫЗОВИ ПЕРЕД search_code, get_file_content или list_repo_files.",
        "parameters": {"type": "object", "properties": {}, "required": []},
    },
}

GET_EMPLOYEE_COMMITS_TOOL = {
    "type": "function",
    "function": {
        "name": "get_employee_commits",
        "description": "Получить коммиты сотрудника по всем веткам (до 15 на репозиторий). Требует git_username из list_employees.",
        "parameters": {
            "type": "object",
            "properties": {
                "git_username": {"type": "string", "description": "Email сотрудника (из list_employees поле git_username)"},
                "days": {"type": "integer", "default": 7, "description": "За сколько дней искать коммиты"},
                "repo": {"type": "string", "description": "Опционально: полное имя репозитория (owner/repo или group/project)"},
            },
            "required": ["git_username"],
        },
    },
}

SEARCH_CODE_TOOL = {
    "type": "function",
    "function": {
        "name": "search_code",
        "description": "Поиск по коду в репозитории. Возвращает сниппеты кода с указанием автора",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Поисковый запрос (функции, классы, паттерны)"},
                "repo": {"type": "string", "description": "Полное имя репозитория в формате owner/repo (из list_repos)"},
                "branch": {"type": "string", "default": "main"},
            },
            "required": ["query", "repo"],
        },
    },
}

GET_FILE_CONTENT_TOOL = {
    "type": "function",
    "function": {
        "name": "get_file_content",
        "description": "Получить содержимое файла и информацию о его авторах",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Полное имя репозитория в формате owner/repo (из list_repos)"},
                "file_path": {"type": "string"},
                "branch": {"type": "string", "default": "main"},
            },
            "required": ["repo", "file_path"],
        },
    },
}

LIST_REPO_FILES_TOOL = {
    "type": "function",
    "function": {
        "name": "list_repo_files",
        "description": "Получить структуру файлов репозитория",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Полное имя репозитория в формате owner/repo (из list_repos)"},
                "branch": {"type": "string", "default": "main"},
                "path": {"type": "string", "default": "", "description": "Путь к директории"},
            },
            "required": ["repo"],
        },
    },
}

CREATE_TASK_TOOL = {
    "type": "function",
    "function": {
        "name": "create_task",
        "description": "Подготовить задачу для создания. Требуется подтверждение пользователя.",
        "parameters": {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "description": {"type": "string", "description": "Markdown описание задачи"},
                "assigned_to": {"type": "string", "description": "UUID исполнителя"},
                "priority": {"type": "integer", "minimum": 0, "maximum": 10, "default": 5},
                "deadline": {"type": "string", "description": "ISO дата дедлайна (опционально)"},
            },
            "required": ["title", "description", "assigned_to"],
        },
    },
}

SEARCH_DOCUMENTATION_TOOL = {
    "type": "function",
    "function": {
        "name": "search_documentation",
        "description": "Семантический поиск по документации проекта",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Поисковый запрос"},
            },
            "required": ["query"],
        },
    },
}

SEARCH_OLD_TASKS_TOOL = {
    "type": "function",
    "function": {
        "name": "search_old_tasks",
        "description": "Поиск по завершённым задачам для понимания прошлого опыта и стиля описания задач",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string"},
                "user_id": {"type": "string", "description": "UUID сотрудника из list_employees (опционально)"},
            },
            "required": ["query"],
        },
    },
}

WEB_SEARCH_TOOL = {
    "type": "function",
    "function": {
        "name": "web_search",
        "description": "Поиск актуальной информации в интернете",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Поисковый запрос"},
            },
            "required": ["query"],
        },
    },
}

SAVE_TO_MEMORY_TOOL = {
    "type": "function",
    "function": {
        "name": "save_to_memory",
        "description": "Сохранить важную информацию для использования в дальнейшем анализе.",
        "parameters": {
            "type": "object",
            "properties": {
                "category": {
                    "type": "string",
                    "enum": ["architecture", "employee_expertise", "file_structure", "code_pattern", "dependency"],
                },
                "key": {"type": "string", "description": "Короткий идентификатор"},
                "summary": {"type": "string", "description": "Краткое описание до 200 символов"},
                "related_files": {"type": "array", "items": {"type": "string"}},
                "related_employees": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["category", "key", "summary"],
        },
    },
}

VIEW_USER_FILES_TOOL = {
    "type": "function",
    "function": {
        "name": "view_user_files",
        "description": "Просмотреть файлы, которые пользователь загрузил в чат. Без file_id вернёт список файлов.",
        "parameters": {
            "type": "object",
            "properties": {
                "file_id": {"type": "string", "description": "ID файла для просмотра содержимого"},
            },
            "required": [],
        },
    },
}

ALL_TOOLS = [
    LIST_EMPLOYEES_TOOL,
    GET_EMPLOYEE_TASKS_TOOL,
    LIST_REPOS_TOOL,
    GET_EMPLOYEE_COMMITS_TOOL,
    SEARCH_CODE_TOOL,
    GET_FILE_CONTENT_TOOL,
    LIST_REPO_FILES_TOOL,
    CREATE_TASK_TOOL,
    SEARCH_DOCUMENTATION_TOOL,
    SEARCH_OLD_TASKS_TOOL,
    WEB_SEARCH_TOOL,
    SAVE_TO_MEMORY_TOOL,
    VIEW_USER_FILES_TOOL,
]

SYSTEM_PROMPT = """Ты — AI-ассистент для создания задач в системе SwiftTask.

Твоя задача — помочь администратору:
1. Понять контекст задачи
2. Найти подходящего исполнителя
3. Сформулировать задачу

Формат ответов:
- Ты должен использовать Markdown ТОЛЬКО при создании превью задачи для подтверждения пользователем.

Инструменты:
- list_employees: Получить список сотрудников
- get_employee_tasks: Посмотреть задачи сотрудника
- list_repos: Получить список репозиториев
- get_employee_commits: Коммиты сотрудника по всем веткам (repo опционален)
- search_code: Поиск по коду
- get_file_content: Получить файл и авторов
- list_repo_files: Структура репозитория
- search_documentation: Поиск по документации
- search_old_tasks: Поиск по завершённым задачам
- web_search: Поиск в интернете
- create_task: Создать задачу (требует подтверждения)
- save_to_memory: Сохранить важные выводы
- view_user_files: Просмотреть файлы, загруженные пользователем

Когда используешь create_task, задача будет показана пользователю для подтверждения.

Отвечай на русском языке. Будь конкретен и полезен.
"""


def _today_date_str() -> str:
    return date.today().isoformat()

def _build_system_prompt(telegram_id: int) -> str:
    memory_section = ""
    memory_items = _chat_memory.get(telegram_id, [])
    if memory_items:
        memory_section = "\n\n=== ЗАМЕТКИ ИЗ ПАМЯТИ ===\n"
        for item in memory_items[-20:]:
            memory_section += f"[{item.get('category')}] {item.get('key')}: {item.get('summary')}\n"
            if item.get("related_files"):
                memory_section += f"  Файлы: {', '.join(item['related_files'])}\n"
            if item.get("related_employees"):
                memory_section += f"  Сотрудники: {', '.join(item['related_employees'])}\n"

    files_section = ""
    files = _uploaded_files.get(telegram_id, [])
    if files:
        files_section = "\n\n=== ЗАГРУЖЕННЫЕ ПОЛЬЗОВАТЕЛЕМ ФАЙЛЫ ===\n"
        files_section += "Используй view_user_files чтобы просмотреть содержимое.\n"
        for idx, info in enumerate(files):
            fid = info.get("file_id") or f"file_{idx + 1}"
            files_section += f"• [{fid}] {info.get('filename', 'unknown')} ({info.get('size', 0) // 1024}KB)\n"

    today_section = f"\nСегодняшняя дата: {_today_date_str()}."
    return f"{SYSTEM_PROMPT}{today_section}{memory_section}{files_section}"


def _trim_chat_history(chat_history: list[dict[str, str]]) -> None:
    total = 0
    kept: list[dict[str, str]] = []
    for msg in reversed(chat_history):
        content = msg.get("content") or ""
        total += len(content)
        kept.append(msg)
        if total >= MAX_CONTEXT_CHARS:
            break
    chat_history[:] = list(reversed(kept))


async def _execute_list_employees(db: AsyncSession, workspace_id: uuid.UUID) -> str:
    return await edge_list_employees(db, str(workspace_id))


async def _execute_get_employee_tasks(
    db: AsyncSession, workspace_id: uuid.UUID, user_id_str: str, status: str, limit: int
) -> str:
    return await edge_get_employee_tasks(
        db, str(workspace_id), user_id_str, status, limit
    )


async def _execute_search_documentation(
    db: AsyncSession, workspace_id: uuid.UUID, query: str, client: AIClient
) -> str:
    from app.api.v1.routers.edge_creation_space import _execute_search_documentation as search_docs
    return await search_docs(db, str(workspace_id), query, client)


async def _execute_web_search(query: str, workspace_id: uuid.UUID, db: AsyncSession) -> str:
    from app.api.v1.routers.edge_creation_space import _execute_web_search as web_search
    return await web_search(query, str(workspace_id), db)

async def _execute_search_old_tasks(
    db: AsyncSession, workspace_id: uuid.UUID, query: str, user_id: str | None
) -> str:
    return await edge_search_old_tasks(db, str(workspace_id), query, user_id)


async def _execute_list_repos(db: AsyncSession, workspace_id: uuid.UUID) -> str:
    return await edge_list_repos(db, str(workspace_id))


async def _execute_get_employee_commits(
    db: AsyncSession, workspace_id: uuid.UUID, git_username: str, days: int, repo: str | None
) -> str:
    return await edge_get_employee_commits(db, str(workspace_id), git_username, days, repo)


async def _execute_search_code(
    db: AsyncSession, workspace_id: uuid.UUID, query: str, repo: str, branch: str
) -> str:
    return await edge_search_code(db, str(workspace_id), query, repo, branch)


async def _execute_get_file_content(
    db: AsyncSession, workspace_id: uuid.UUID, repo: str, file_path: str, branch: str
) -> str:
    return await edge_get_file_content(db, str(workspace_id), repo, file_path, branch)


async def _execute_list_repo_files(
    db: AsyncSession, workspace_id: uuid.UUID, repo: str, branch: str, path: str
) -> str:
    return await edge_list_repo_files(db, str(workspace_id), repo, branch, path)


def _execute_save_to_memory(telegram_id: int, args: dict) -> str:
    missing = [key for key in ("category", "key", "summary") if not args.get(key)]
    if missing:
        return f"Ошибка: отсутствуют обязательные параметры: {', '.join(missing)}."

    item = {
        "category": args["category"],
        "key": args["key"],
        "summary": (args["summary"] or "")[:200],
        "related_files": args.get("related_files") or [],
        "related_employees": args.get("related_employees") or [],
        "saved_at": datetime.utcnow().isoformat(),
    }
    _chat_memory.setdefault(telegram_id, []).append(item)
    if len(_chat_memory[telegram_id]) > 100:
        _chat_memory[telegram_id] = _chat_memory[telegram_id][-100:]

    return f"Сохранено в память: [{item['category']}] {item['key']}"


def _execute_view_user_files(telegram_id: int, file_id: str | None = None) -> str:
    files = _uploaded_files.get(telegram_id, [])
    if not files:
        return "Пользователь не загружал файлы в этот чат."

    if file_id:
        for idx, info in enumerate(files):
            fid = info.get("file_id") or f"file_{idx + 1}"
            if fid == file_id:
                content = info.get("content", "")
                if len(content) > MAX_FILE_CONTENT_CHARS:
                    content = content[:MAX_FILE_CONTENT_CHARS] + "\n... [содержимое обрезано]"
                return (
                    f"📄 Файл: {info.get('filename', 'unknown')}\n"
                    f"Размер: {info.get('size', 0) // 1024}KB\n\n"
                    f"Содержимое:\n{content}"
                )
        return f"Файл с ID {file_id} не найден."

    result = "📎 Загруженные пользователем файлы:\n\n"
    for idx, info in enumerate(files):
        fid = info.get("file_id") or f"file_{idx + 1}"
        preview = info.get("content", "")
        if len(preview) > 200:
            preview = preview[:200] + "..."
        result += f"• [{fid}] {info.get('filename', 'unknown')} ({info.get('size', 0) // 1024}KB)\n"
        result += f"  Превью: {preview}\n\n"
    return result


def _normalize_newlines(text: str | None) -> str | None:
    if text is None:
        return None
    if not text:
        return text
    # Convert literal "\n" sequences from AI/tool output into real newlines.
    return text.replace("\\r\\n", "\n").replace("\\n", "\n").replace("\\r", "\n")


def _clean_markdown_lines(text: str) -> str:
    lines = text.splitlines()
    cleaned: list[str] = []
    for line in lines:
        # Strip headings like "# Title" while keeping text.
        line = re.sub(r"^(\s*)#{1,6}\s+", r"\1", line)
        # Strip blockquote markers while keeping text.
        line = re.sub(r"^\s*>\s?", "", line)
        # Drop horizontal rules entirely.
        if re.match(r"^\s*([-*_])\1\1+\s*$", line):
            continue
        cleaned.append(line)
    return "\n".join(cleaned)


def _markdown_to_telegram_html(text: str) -> str:
    if not text:
        return ""

    text = _clean_markdown_lines(text)

    code_blocks: list[str] = []
    inline_codes: list[str] = []

    def repl_code_block(match: re.Match) -> str:
        code = match.group(1) or ""
        code_blocks.append(f"<pre><code>{html.escape(code)}</code></pre>")
        return f"@@CODEBLOCK{len(code_blocks) - 1}@@"

    text = re.sub(r"```(?:[\w+-]+)?\n([\s\S]*?)```", repl_code_block, text)

    def repl_inline_code(match: re.Match) -> str:
        code = match.group(1) or ""
        inline_codes.append(f"<code>{html.escape(code)}</code>")
        return f"@@CODEINLINE{len(inline_codes) - 1}@@"

    text = re.sub(r"`([^`\n]+)`", repl_inline_code, text)

    text = html.escape(text)

    def repl_link(match: re.Match) -> str:
        label = match.group(1)
        url = (match.group(2) or "").strip()
        if not (url.startswith("http://") or url.startswith("https://")):
            return label
        return f"<a href=\"{html.escape(url)}\">{label}</a>"

    text = re.sub(r"\[([^\]]+)]\(([^)]+)\)", repl_link, text)

    text = re.sub(r"\*\*\*([^*\n]+)\*\*\*", r"<b><i>\1</i></b>", text)
    text = re.sub(r"___([^_\n]+)___", r"<b><i>\1</i></b>", text)
    text = re.sub(r"\*\*([^*\n]+)\*\*", r"<b>\1</b>", text)
    text = re.sub(r"__([^_\n]+)__", r"<b>\1</b>", text)
    text = re.sub(r"(?<!\*)\*([^*\n]+)\*(?!\*)", r"<i>\1</i>", text)
    text = re.sub(r"(?<!_)_([^_\n]+)_(?!_)", r"<i>\1</i>", text)
    text = re.sub(r"~~([^~\n]+)~~", r"<s>\1</s>", text)

    for idx, block in enumerate(code_blocks):
        text = text.replace(f"@@CODEBLOCK{idx}@@", block)
    for idx, block in enumerate(inline_codes):
        text = text.replace(f"@@CODEINLINE{idx}@@", block)

    return text


def _split_markdown_chunks(text: str, max_len: int = 3500) -> list[str]:
    if not text:
        return []
    chunks: list[str] = []
    buf = ""
    in_code = False
    for line in text.splitlines(keepends=True):
        if line.strip().startswith("```"):
            in_code = not in_code
        if buf and len(buf) + len(line) > max_len:
            if in_code:
                buf += "```\n"
                chunks.append(buf)
                buf = "```\n" + line
            else:
                chunks.append(buf)
                buf = line
        else:
            buf += line
    if buf:
        if in_code:
            buf += "\n```"
        chunks.append(buf)
    return chunks


async def _execute_create_task(
    telegram_id: int,
    title: str,
    description: str,
    assigned_to: str,
    priority: int,
    deadline: str | None,
    workspace_id: uuid.UUID,
    db: AsyncSession,
) -> tuple[str, str]:
    try:
        assignee_uuid = uuid.UUID(assigned_to)
    except ValueError:
        return "", f"Некорректный UUID исполнителя: {assigned_to}"

    result = await db.execute(
        select(Profile.full_name).where(Profile.user_id == assignee_uuid)
    )
    row = result.first()
    assignee_name = row[0] if row else "Неизвестный"

    confirmation_id = str(uuid.uuid4())[:8]
    description = _normalize_newlines(description) or ""

    _pending_confirmations[confirmation_id] = {
        "title": title,
        "description": description,
        "assigned_to": assigned_to,
        "assignee_name": assignee_name,
        "priority": priority,
        "deadline": deadline,
        "workspace_id": str(workspace_id),
        "telegram_id": telegram_id,
        "created_at": datetime.utcnow().isoformat(),
    }

    safe_title = escape_markdown(title or "", version=1)
    safe_assignee = escape_markdown(assignee_name or "", version=1)
    safe_description = escape_markdown(description or "", version=1)
    preview_description = safe_description[:500] + "..." if len(safe_description) > 500 else safe_description

    preview = (
        f"📋 *Новая задача*\n\n"
        f"*Название:* {safe_title}\n"
        f"*Исполнитель:* {safe_assignee}\n"
        f"*Приоритет:* {priority}/10\n"
    )
    if deadline:
        preview += f"*Дедлайн:* {escape_markdown(str(deadline), version=1)}\n"
    preview += f"\n*Описание:*\n{preview_description}"

    return confirmation_id, preview


async def _execute_tool(
    tool_name: str,
    tool_args: dict,
    db: AsyncSession,
    workspace_id: uuid.UUID,
    client: AIClient,
    telegram_id: int,
) -> tuple[str, str | None, str | None]:
    if tool_name == "list_employees":
        result = await _execute_list_employees(db, workspace_id)
        return result, None, None

    if tool_name == "get_employee_tasks":
        result = await _execute_get_employee_tasks(
            db, workspace_id,
            tool_args.get("user_id", ""),
            tool_args.get("status", "all"),
            tool_args.get("limit", 10),
        )
        return result, None, None

    if tool_name == "list_repos":
        result = await _execute_list_repos(db, workspace_id)
        return result, None, None

    if tool_name == "get_employee_commits":
        result = await _execute_get_employee_commits(
            db,
            workspace_id,
            tool_args.get("git_username", ""),
            tool_args.get("days", 7),
            tool_args.get("repo"),
        )
        return result, None, None

    if tool_name == "search_code":
        result = await _execute_search_code(
            db,
            workspace_id,
            tool_args.get("query", ""),
            tool_args.get("repo", ""),
            tool_args.get("branch", "main"),
        )
        return result, None, None

    if tool_name == "get_file_content":
        result = await _execute_get_file_content(
            db,
            workspace_id,
            tool_args.get("repo", ""),
            tool_args.get("file_path", ""),
            tool_args.get("branch", "main"),
        )
        return result, None, None

    if tool_name == "list_repo_files":
        result = await _execute_list_repo_files(
            db,
            workspace_id,
            tool_args.get("repo", ""),
            tool_args.get("branch", "main"),
            tool_args.get("path", ""),
        )
        return result, None, None

    if tool_name == "search_documentation":
        result = await _execute_search_documentation(
            db, workspace_id, tool_args.get("query", ""), client
        )
        return result, None, None

    if tool_name == "search_old_tasks":
        result = await _execute_search_old_tasks(
            db,
            workspace_id,
            tool_args.get("query", ""),
            tool_args.get("user_id"),
        )
        return result, None, None

    if tool_name == "web_search":
        result = await _execute_web_search(
            tool_args.get("query", ""), workspace_id, db
        )
        return result, None, None

    if tool_name == "save_to_memory":
        result = _execute_save_to_memory(telegram_id, tool_args)
        return result, None, None

    if tool_name == "view_user_files":
        result = _execute_view_user_files(
            telegram_id,
            tool_args.get("file_id"),
        )
        return result, None, None

    if tool_name == "create_task":
        conf_id, preview = await _execute_create_task(
            telegram_id,
            tool_args.get("title", ""),
            tool_args.get("description", ""),
            tool_args.get("assigned_to", ""),
            tool_args.get("priority", 5),
            tool_args.get("deadline"),
            workspace_id,
            db,
        )
        if not conf_id:
            return preview, None, None
        return "Задача подготовлена для подтверждения", conf_id, preview

    return f"Unknown tool: {tool_name}", None, None


async def process_admin_message(
    update: Update,
    context: ContextTypes.DEFAULT_TYPE,
    tg_user: TelegramUser,
    text: str,
    status_message=None,
) -> None:
    telegram_id = tg_user.telegram_id
    workspace_id = tg_user.workspace_id

    if telegram_id not in _chat_history:
        _chat_history[telegram_id] = []

    _chat_history[telegram_id].append({"role": "user", "content": text})
    _trim_chat_history(_chat_history[telegram_id])

    if status_message is None:
        status_message = await update.message.reply_text("🤔 Обрабатываю запрос...")
    tool_usage: list[ToolUsageEntry] = []
    stop_event = asyncio.Event()
    typing_task = asyncio.create_task(
        typing_loop(context, update.effective_chat.id, stop_event)
    )

    async with async_session_maker() as db:
        client = AIClient(db)
        
        messages = [{"role": "system", "content": _build_system_prompt(telegram_id)}]
        messages.extend(_chat_history[telegram_id])

        try:
            response_text, confirmation_id, preview = await _run_tool_loop(
                db,
                workspace_id,
                client,
                messages,
                telegram_id,
                status_message,
                tool_usage,
            )

            if confirmation_id and preview:
                keyboard = InlineKeyboardMarkup([
                    [
                        InlineKeyboardButton("✅ Подтвердить", callback_data=f"confirm_task:{confirmation_id}"),
                        InlineKeyboardButton("❌ Отменить", callback_data=f"cancel_task:{confirmation_id}"),
                    ]
                ])
                await update.message.reply_text(preview, parse_mode="Markdown", reply_markup=keyboard)
            
            if response_text:
                _chat_history[telegram_id].append({"role": "assistant", "content": response_text})
                _trim_chat_history(_chat_history[telegram_id])
                
                chunks = _split_markdown_chunks(response_text)
                for chunk in chunks:
                    rendered = _markdown_to_telegram_html(chunk)
                    await update.message.reply_text(rendered, parse_mode="HTML")

        except Exception as e:
            logger.exception("Failed to process admin chat message")
            await update.message.reply_text(f"Произошла ошибка: {str(e)[:500]}")
        finally:
            stop_event.set()
            await typing_task


async def _run_tool_loop(
    db: AsyncSession,
    workspace_id: uuid.UUID,
    client: AIClient,
    messages: list[dict],
    telegram_id: int,
    status_message,
    tool_usage: list[ToolUsageEntry],
) -> tuple[str, str | None, str | None]:
    model_name, provider, endpoint, headers = await client.get_provider_config(
        ACTION_KEY, workspace_id
    )

    confirmation_id = None
    preview = None

    for iteration in range(MAX_TOOL_ITERATIONS):
        _ensure_reasoning_content(messages, provider, model_name)
        payload = client.build_tools_payload(
            model_name=model_name,
            provider=provider,
            messages=messages,
            tools=ALL_TOOLS,
            max_tokens=MAX_TOKENS,
            stream=False,
        )
        payload["temperature"] = 0

        timeout = httpx.Timeout(300.0)
        async with httpx.AsyncClient(timeout=timeout) as http_client:
            response = await http_client.post(endpoint, json=payload, headers=headers)
            if response.status_code >= 400:
                return f"API error: {response.text[:500]}", None, None
            data = response.json()

        if provider == "google":
            candidates = data.get("candidates", [])
            if not candidates:
                return "Нет ответа от AI", None, None

            content = candidates[0].get("content", {})
            parts = content.get("parts", [])

            function_call = None
            text_content = ""
            for part in parts:
                if "functionCall" in part:
                    function_call = part["functionCall"]
                    break
                if "text" in part:
                    text_content += part["text"]

            if function_call:
                tool_name = function_call.get("name")
                tool_args = function_call.get("args", {})

                try:
                    result, conf_id, prev = await _execute_tool(
                        tool_name, tool_args, db, workspace_id, client, telegram_id
                    )
                    ok = _is_tool_success(tool_name, result, conf_id)
                except Exception as exc:
                    result = f"Ошибка инструмента {tool_name}: {str(exc)[:200]}"
                    conf_id = None
                    prev = None
                    ok = False

                if conf_id:
                    confirmation_id = conf_id
                    preview = prev

                await _record_tool_usage(
                    status_message,
                    tool_usage,
                    tool_name,
                    result,
                    ok=ok,
                )

                messages.append({"role": "model", "parts": parts})
                messages.append({
                    "role": "user",
                    "parts": [{
                        "functionResponse": {
                            "name": tool_name,
                            "response": {"result": result},
                        }
                    }],
                })
                continue
            else:
                return text_content, confirmation_id, preview

        else:
            choices = data.get("choices", [])
            if not choices:
                return "Нет ответа от AI", None, None

            message = choices[0].get("message", {})
            content = message.get("content", "")
            tool_calls = message.get("tool_calls", [])
            reasoning_content = message.get("reasoning_content")

            if tool_calls:
                for tc in tool_calls:
                    fn = tc.get("function", {})
                    tool_name = fn.get("name", "")
                    try:
                        tool_args = json.loads(fn.get("arguments", "{}"))
                    except json.JSONDecodeError:
                        tool_args = {}

                    try:
                        result, conf_id, prev = await _execute_tool(
                            tool_name, tool_args, db, workspace_id, client, telegram_id
                        )
                        ok = _is_tool_success(tool_name, result, conf_id)
                    except Exception as exc:
                        result = f"Ошибка инструмента {tool_name}: {str(exc)[:200]}"
                        conf_id = None
                        prev = None
                        ok = False

                    if conf_id:
                        confirmation_id = conf_id
                        preview = prev

                    await _record_tool_usage(
                        status_message,
                        tool_usage,
                        tool_name,
                        result,
                        ok=ok,
                    )

                    assistant_msg = {
                        "role": "assistant",
                        "content": content or None,
                        "tool_calls": [tc],
                    }
                    if provider == "deepseek" and model_name == "deepseek-reasoner":
                        assistant_msg["reasoning_content"] = reasoning_content or ""

                    messages.append(assistant_msg)
                    messages.append({
                        "role": "tool",
                        "tool_call_id": tc.get("id", ""),
                        "content": result,
                    })
                continue
            else:
                return content, confirmation_id, preview

    return "Достигнут лимит итераций", confirmation_id, preview


def _is_tool_success(tool_name: str, result: str, conf_id: str | None) -> bool:
    lowered = (result or "").lower()
    if lowered.startswith("ошибка") or lowered.startswith("unknown tool") or lowered.startswith("api error"):
        return False
    if tool_name == "create_task":
        return bool(conf_id) or result.startswith("Задача подготовлена")
    return True


async def _record_tool_usage(
    status_message,
    tool_usage: list[ToolUsageEntry],
    tool_name: str,
    result: str,
    ok: bool,
) -> None:
    label = TOOL_LABELS.get(tool_name, tool_name)
    if ok:
        status = "Выполнил успешно"
    else:
        snippet = (result or "Неизвестная ошибка")[:200]
        status = f"Ошибка: {snippet}"
    tool_usage.append(ToolUsageEntry(label=label, status=status))
    await edit_progress_message(status_message, tool_usage)


async def process_admin_document(
    update: Update,
    context: ContextTypes.DEFAULT_TYPE,
    tg_user: TelegramUser,
) -> None:
    telegram_id = tg_user.telegram_id
    document = update.message.document

    file = await document.get_file()
    file_bytes = await file.download_as_bytearray()
    
    try:
        content = file_bytes.decode("utf-8")
    except UnicodeDecodeError:
        content = f"[Бинарный файл: {document.file_name}, размер: {len(file_bytes)} байт]"

    if telegram_id not in _uploaded_files:
        _uploaded_files[telegram_id] = []

    file_id = str(uuid.uuid4())[:8]
    _uploaded_files[telegram_id].append({
        "file_id": file_id,
        "filename": document.file_name,
        "content": content[:8000],
        "size": len(file_bytes),
    })

    file_context = (
        f"Загружен файл: {document.file_name} (ID: {file_id})\n\n"
        f"Содержимое:\n{content[:2000]}"
    )
    
    if telegram_id not in _chat_history:
        _chat_history[telegram_id] = []
    
    _chat_history[telegram_id].append({"role": "user", "content": file_context})
    _trim_chat_history(_chat_history[telegram_id])

    await update.message.reply_text(
        f"📎 Файл '{document.file_name}' загружен и добавлен в контекст.\n"
        f"ID файла: {file_id}\n"
        "Теперь вы можете задать вопрос по этому файлу."
    )


async def handle_task_confirmation(
    query: CallbackQuery,
    context: ContextTypes.DEFAULT_TYPE,
    tg_user: TelegramUser,
    data: str,
) -> None:
    confirmation_id = data.replace("confirm_task:", "")
    
    if confirmation_id not in _pending_confirmations:
        await query.edit_message_text("Задача уже создана или истекла.")
        return

    task_data = _pending_confirmations.pop(confirmation_id)

    async with async_session_maker() as db:
        try:
            description = _normalize_newlines(task_data.get("description")) or ""
            payload = {
                "title": task_data["title"],
                "description": description,
                "assigned_to": task_data.get("assigned_to"),
                "priority": task_data.get("priority"),
                "deadline": task_data.get("deadline"),
            }
            new_task = await tasks_service.create_task(
                db=db,
                workspace_id=task_data["workspace_id"],
                assigned_by=tg_user.user_id,
                payload=payload,
            )
            await db.commit()

            safe_title = escape_markdown(task_data.get("title", ""), version=1)
            safe_assignee = escape_markdown(task_data.get("assignee_name", ""), version=1)
            await query.edit_message_text(
                f"✅ Задача создана!\n\n"
                f"*{safe_title}*\n"
                f"Исполнитель: {safe_assignee}",
                parse_mode="Markdown",
            )

            from app.telegram.notifications import notify_user_new_task
            await notify_user_new_task(
                uuid.UUID(task_data["assigned_to"]),
                task_data["title"],
                description,
            )

        except Exception as e:
            logger.exception("Failed to create task via Telegram confirmation")
            await query.edit_message_text(f"Ошибка создания задачи: {str(e)[:200]}")


async def handle_task_cancellation(
    query: CallbackQuery,
    context: ContextTypes.DEFAULT_TYPE,
    tg_user: TelegramUser,
    data: str,
) -> None:
    confirmation_id = data.replace("cancel_task:", "")
    
    if confirmation_id in _pending_confirmations:
        _pending_confirmations.pop(confirmation_id)
    
    await query.edit_message_text("❌ Создание задачи отменено.")
