from __future__ import annotations

import asyncio
import json
import logging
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
from app.db.models.task import Task
from app.db.session import SessionLocal as async_session_maker
from app.services.ai_client import AIClient
from app.services import tasks as tasks_service
from app.services.problem_reports import list_open_reports, resolve_problem_report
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
from app.telegram.markdown import (
    markdown_to_telegram_html,
    normalize_newlines,
    split_markdown_chunks,
)

import httpx

ACTION_KEY = "creation_space"
MAX_TOKENS = 48196
MAX_TOOL_ITERATIONS = 100
MAX_FILE_CONTENT_CHARS = 25000
MAX_CONTEXT_CHARS = 10_000
PROBLEM_ACTION_KEY = "problem_solver"
PROBLEM_MAX_TOKENS = 12000
PROBLEM_MAX_TOOL_ITERATIONS = 40

_pending_confirmations: dict[str, dict[str, Any]] = {}
_uploaded_files: dict[int, list[dict[str, Any]]] = {}
_chat_history: dict[int, list[dict[str, str]]] = {}
_chat_memory: dict[int, list[dict[str, Any]]] = {}
_chat_mode: dict[int, str] = {}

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
    "get_task": "Детали задачи",
    "update_task": "Обновление задачи",
    "resolve_problem_report": "Закрытие проблемы",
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

GET_TASK_TOOL = {
    "type": "function",
    "function": {
        "name": "get_task",
        "description": "Получить подробности задачи по ID",
        "parameters": {
            "type": "object",
            "properties": {
                "task_id": {"type": "string", "description": "UUID задачи"},
            },
            "required": ["task_id"],
        },
    },
}

UPDATE_TASK_TOOL = {
    "type": "function",
    "function": {
        "name": "update_task",
        "description": "Обновить задачу (дедлайн, приоритет, исполнитель, статус). Используй после решения проблемы.",
        "parameters": {
            "type": "object",
            "properties": {
                "task_id": {"type": "string", "description": "UUID задачи"},
                "patch": {
                    "type": "object",
                    "properties": {
                        "title": {"type": "string"},
                        "description": {"type": "string"},
                        "assigned_to": {"type": "string", "description": "UUID сотрудника"},
                        "status": {
                            "type": "string",
                            "enum": ["pending", "in_progress", "completed"],
                        },
                        "priority": {"type": "integer", "minimum": 0, "maximum": 10},
                        "deadline": {"type": "string", "description": "ISO дата дедлайна"},
                    },
                },
            },
            "required": ["task_id", "patch"],
        },
    },
}

RESOLVE_PROBLEM_REPORT_TOOL = {
    "type": "function",
    "function": {
        "name": "resolve_problem_report",
        "description": "Отметить проблему решённой после внесения изменений",
        "parameters": {
            "type": "object",
            "properties": {
                "report_id": {"type": "string", "description": "UUID отчёта"},
                "resolution_note": {"type": "string", "description": "Краткое описание решения"},
            },
            "required": ["report_id"],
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

PROBLEM_SOLVER_TOOLS = [
    *ALL_TOOLS,
    GET_TASK_TOOL,
    UPDATE_TASK_TOOL,
    RESOLVE_PROBLEM_REPORT_TOOL,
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

PROBLEM_SOLVER_PROMPT = """Ты — Problem Solver для администраторов в системе SwiftTask.

Твоя задача — решить проблемы, которые исполнители сообщили по задачам.

Правила:
- Сначала кратко сформулируй проблему и варианты решения.
- Если нужно изменить задачу, используй update_task.
- После решения ОБЯЗАТЕЛЬНО вызови resolve_problem_report с report_id и короткой заметкой.
- Если нужно переназначить задачу, сначала используй list_employees, чтобы получить UUID.
- КРИТИЧНО: выполняй только те изменения, которые администратор ЯВНО попросил.
- Не добавляй дополнительные изменения по умолчанию (дедлайн, исполнитель, приоритет, статус, описание).
- Если есть несколько вариантов или нужно дополнительное действие — сначала уточни и получи подтверждение.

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


def _format_problem_reports(reports: list[dict[str, Any]]) -> str:
    if not reports:
        return "Открытых проблем нет."
    lines = ["Открытые проблемы:"]
    for idx, report in enumerate(reports, start=1):
        deadline = report.get("task_deadline")
        deadline_str = deadline.isoformat() if isinstance(deadline, datetime) else "—"
        reporter = report.get("reporter_name") or report.get("reporter_id")
        lines.append(
            f"{idx}) report_id={report.get('id')} task_id={report.get('task_id')}"
        )
        lines.append(f"   Задача: {report.get('task_title')}")
        lines.append(f"   Дедлайн: {deadline_str}")
        lines.append(f"   Исполнитель: {reporter}")
        lines.append(f"   Проблема: {report.get('summary')}")
        if report.get("details"):
            lines.append(f"   Детали: {report.get('details')}")
    return "\n".join(lines)


def _build_problem_solver_prompt(
    reports: list[dict[str, Any]],
    telegram_id: int,
) -> str:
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
    reports_section = f"\n\n{_format_problem_reports(reports)}"
    return f"{PROBLEM_SOLVER_PROMPT}{today_section}{memory_section}{files_section}{reports_section}"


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


async def _execute_get_task(db: AsyncSession, workspace_id: uuid.UUID, task_id: str) -> str:
    try:
        task_uuid = uuid.UUID(task_id)
    except ValueError:
        return "Ошибка: некорректный task_id"

    result = await db.execute(
        select(Task).where(Task.id == task_uuid, Task.workspace_id == workspace_id)
    )
    task = result.scalars().first()
    if not task:
        return "Задача не найдена"

    data = {
        "id": str(task.id),
        "title": task.title,
        "description": task.description,
        "assigned_to": str(task.assigned_to) if task.assigned_to else None,
        "status": task.status,
        "priority": task.priority,
        "deadline": task.deadline.isoformat() if task.deadline else None,
    }
    return json.dumps(data, ensure_ascii=False, indent=2)


def _parse_datetime(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        return value
    if isinstance(value, str):
        value = value.strip()
        if not value:
            return None
        try:
            return datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
    return None


async def _execute_update_task(
    db: AsyncSession,
    workspace_id: uuid.UUID,
    user_id: uuid.UUID,
    task_id: str,
    patch: dict,
) -> str:
    if not isinstance(patch, dict) or not patch:
        return "Ошибка: patch обязателен"

    allowed_fields = {
        "title",
        "description",
        "assigned_to",
        "status",
        "priority",
        "deadline",
    }
    extra_fields = set(patch.keys()) - allowed_fields
    if extra_fields:
        return f"Ошибка: недопустимые поля patch: {', '.join(sorted(extra_fields))}"

    if "deadline" in patch:
        parsed = _parse_datetime(patch.get("deadline"))
        if patch.get("deadline") and not parsed:
            return "Ошибка: не удалось распознать deadline"
        patch["deadline"] = parsed

    if "assigned_to" in patch and patch.get("assigned_to"):
        try:
            uuid.UUID(str(patch.get("assigned_to")))
        except ValueError:
            return "Ошибка: assigned_to должен быть UUID"

    try:
        task = await tasks_service.update_task(
            db,
            workspace_id=str(workspace_id),
            task_id=task_id,
            user_id=user_id,
            is_admin=True,
            patch=patch,
        )
    except Exception as exc:
        return f"Ошибка обновления задачи: {str(exc)[:200]}"

    return (
        f"Задача обновлена: статус={task.status}, "
        f"приоритет={task.priority}, дедлайн="
        f"{task.deadline.isoformat() if task.deadline else '—'}"
    )


async def _execute_resolve_problem_report(
    db: AsyncSession,
    report_id: str,
    resolver_id: uuid.UUID,
    resolution_note: str | None,
) -> str:
    resolved = await resolve_problem_report(
        db=db,
        report_id=report_id,
        resolver_id=resolver_id,
        resolution_note=resolution_note,
    )
    if not resolved:
        return "Ошибка: отчет не найден"
    return "Отчет помечен как решенный"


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
    description = normalize_newlines(description) or ""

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


async def _execute_problem_tool(
    tool_name: str,
    tool_args: dict,
    db: AsyncSession,
    workspace_id: uuid.UUID,
    client: AIClient,
    telegram_id: int,
    telegram_user_id: uuid.UUID,
) -> tuple[str, str | None, str | None]:
    if tool_name == "get_task":
        result = await _execute_get_task(
            db, workspace_id, tool_args.get("task_id", "")
        )
        return result, None, None

    if tool_name == "update_task":
        result = await _execute_update_task(
            db,
            workspace_id,
            telegram_user_id,
            tool_args.get("task_id", ""),
            tool_args.get("patch", {}),
        )
        return result, None, None

    if tool_name == "resolve_problem_report":
        result = await _execute_resolve_problem_report(
            db,
            tool_args.get("report_id", ""),
            telegram_user_id,
            tool_args.get("resolution_note"),
        )
        return result, None, None

    return await _execute_tool(
        tool_name,
        tool_args,
        db,
        workspace_id,
        client,
        telegram_id,
    )


async def process_admin_message(
    update: Update,
    context: ContextTypes.DEFAULT_TYPE,
    tg_user: TelegramUser,
    text: str,
    status_message=None,
) -> None:
    telegram_id = tg_user.telegram_id
    workspace_id = tg_user.workspace_id
    admin_user_id = tg_user.user_id

    if telegram_id not in _chat_history:
        _chat_history[telegram_id] = []

    if status_message is None:
        status_message = await update.message.reply_text("🤔 Обрабатываю запрос...")
    tool_usage: list[ToolUsageEntry] = []
    stop_event = asyncio.Event()
    typing_task = asyncio.create_task(
        typing_loop(context, update.effective_chat.id, stop_event)
    )

    async with async_session_maker() as db:
        client = AIClient(db)

        try:
            open_reports = await list_open_reports(
                db=db,
                workspace_id=str(workspace_id),
                admin_id=admin_user_id,
            )
            mode = "problem" if open_reports else "creation"
            prev_mode = _chat_mode.get(telegram_id)
            if prev_mode and prev_mode != mode:
                _chat_history[telegram_id] = []
            _chat_mode[telegram_id] = mode

            _chat_history[telegram_id].append({"role": "user", "content": text})
            _trim_chat_history(_chat_history[telegram_id])

            if mode == "problem":
                messages = [{"role": "system", "content": _build_problem_solver_prompt(open_reports, telegram_id)}]
                messages.extend(_chat_history[telegram_id])
                response_text, confirmation_id, preview = await _run_problem_solver_loop(
                    db,
                    workspace_id,
                    client,
                    messages,
                    telegram_id,
                    admin_user_id,
                    status_message,
                    tool_usage,
                )
            else:
                messages = [{"role": "system", "content": _build_system_prompt(telegram_id)}]
                messages.extend(_chat_history[telegram_id])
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
                
                chunks = split_markdown_chunks(response_text)
                for chunk in chunks:
                    rendered = markdown_to_telegram_html(chunk)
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


async def _run_problem_solver_loop(
    db: AsyncSession,
    workspace_id: uuid.UUID,
    client: AIClient,
    messages: list[dict],
    telegram_id: int,
    telegram_user_id: uuid.UUID,
    status_message,
    tool_usage: list[ToolUsageEntry],
) -> tuple[str, str | None, str | None]:
    model_name, provider, endpoint, headers = await client.get_provider_config(
        PROBLEM_ACTION_KEY, workspace_id
    )

    confirmation_id = None
    preview = None

    for iteration in range(PROBLEM_MAX_TOOL_ITERATIONS):
        _ensure_reasoning_content(messages, provider, model_name)
        payload = client.build_tools_payload(
            model_name=model_name,
            provider=provider,
            messages=messages,
            tools=PROBLEM_SOLVER_TOOLS,
            max_tokens=PROBLEM_MAX_TOKENS,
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
                    result, conf_id, prev = await _execute_problem_tool(
                        tool_name,
                        tool_args,
                        db,
                        workspace_id,
                        client,
                        telegram_id,
                        telegram_user_id,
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

                await _record_tool_usage(status_message, tool_usage, tool_name, result, ok)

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

        choices = data.get("choices", [])
        if not choices:
            return "Нет ответа от AI", None, None

        message = choices[0].get("message", {})
        if not message:
            return "Нет ответа от AI", None, None

        if message.get("tool_calls"):
            for tc in message.get("tool_calls", []):
                tool_name = tc.get("function", {}).get("name", "")
                args_str = tc.get("function", {}).get("arguments", "{}")
                try:
                    tool_args = json.loads(args_str) if isinstance(args_str, str) else args_str
                except json.JSONDecodeError:
                    tool_args = {}

                try:
                    result, conf_id, prev = await _execute_problem_tool(
                        tool_name,
                        tool_args,
                        db,
                        workspace_id,
                        client,
                        telegram_id,
                        telegram_user_id,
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

                await _record_tool_usage(status_message, tool_usage, tool_name, result, ok)

                assistant_msg = {
                    "role": "assistant",
                    "content": message.get("content"),
                    "tool_calls": [tc],
                }
                if provider == "deepseek" and model_name == "deepseek-reasoner":
                    assistant_msg["reasoning_content"] = message.get("reasoning_content") or ""

                messages.append(assistant_msg)
                messages.append({
                    "role": "tool",
                    "tool_call_id": tc.get("id", ""),
                    "content": result,
                })
            continue

        return message.get("content", ""), confirmation_id, preview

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
            description = normalize_newlines(task_data.get("description")) or ""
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
            from app.twilio.notifications import notify_user_new_task as notify_user_new_task_whatsapp
            await notify_user_new_task_whatsapp(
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
