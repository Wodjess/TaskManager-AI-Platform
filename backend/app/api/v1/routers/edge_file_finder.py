from __future__ import annotations

import asyncio
import fnmatch
import io
import json
import os
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import quote

import httpx
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, status
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.core.deps import get_db
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.file_finder_job import FileFinderJob
from app.db.models.profile import Profile
from app.db.models.task import Task
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.db.session import SessionLocal
from app.schemas.edge_file_finder import (
    EdgeCheckActiveFileFinderRequest,
    EdgeCheckActiveFileFinderResponse,
    EdgeCheckFileFinderRequest,
    EdgeCheckFileFinderResponse,
    EdgeStartFileFinderRequest,
    EdgeStartFileFinderResponse,
    FileFinderResult,
    ToolLogEntry,
)
from app.services.ai_client import AIClient
from app.services.git_providers import GitProviderService

router = APIRouter(prefix="/edge", tags=["edge-file-finder"])

ACTION_KEY = "file_finder"
MAX_TOOL_ITERATIONS = 60
MAX_TOOL_LOG_SIZE = 100
CONFIDENCE_THRESHOLD = 75
LLM_MAX_REQUEST_ATTEMPTS = 3

# === TOOLS ===

LIST_REPOS_TOOL = {
    "type": "function",
    "function": {
        "name": "list_repos",
        "description": "Получить список всех доступных репозиториев для workspace",
        "parameters": {"type": "object", "properties": {}, "required": []},
    },
}

SEARCH_CODE_TOOL = {
    "type": "function",
    "function": {
        "name": "search_code",
        "description": "Поиск по коду в репозитории с поддержкой фильтрации по языку и пагинации",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Поисковый запрос"},
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                "branch": {"type": "string", "default": "main"},
                "language": {
                    "type": "string",
                    "description": "Фильтр по языку программирования (python, typescript, javascript, go, java, rust, cpp, csharp, ruby, php, sql, html, css, yaml, json, shell)"
                },
                "page": {"type": "integer", "default": 1, "description": "Страница результатов (для пагинации)"},
            },
            "required": ["query", "repo"],
        },
    },
}

GET_FILE_CONTENT_TOOL = {
    "type": "function",
    "function": {
        "name": "get_file_content",
        "description": "Получить содержимое файла и информацию об авторах",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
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
        "description": "Получить структуру файлов репозитория с опциональным рекурсивным обходом",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                "branch": {"type": "string", "default": "main"},
                "path": {"type": "string", "default": "", "description": "Путь к директории"},
                "recursive": {"type": "boolean", "default": False, "description": "Рекурсивный обход всех поддиректорий"},
                "max_depth": {"type": "integer", "default": 3, "description": "Максимальная глубина рекурсии (1-5)"},
                "extensions": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Фильтр по расширениям файлов (например: ['.py', '.ts'])"
                },
            },
            "required": ["repo"],
        },
    },
}

SEARCH_FILES_BY_NAME_TOOL = {
    "type": "function",
    "function": {
        "name": "search_files_by_name",
        "description": "Поиск файлов по имени или glob-паттерну (например: '*.test.ts', 'auth*.py')",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                "pattern": {"type": "string", "description": "Glob-паттерн для поиска (например: '*.py', 'auth*', '*.test.ts')"},
                "branch": {"type": "string", "default": "main"},
            },
            "required": ["repo", "pattern"],
        },
    },
}

LIST_BRANCHES_TOOL = {
    "type": "function",
    "function": {
        "name": "list_branches",
        "description": "Получить список веток репозитория",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
            },
            "required": ["repo"],
        },
    },
}

GET_EMPLOYEE_COMMITS_TOOL = {
    "type": "function",
    "function": {
        "name": "get_employee_commits",
        "description": "Получить коммиты сотрудника по всем веткам (до 15 на репозиторий) с измененными файлами.",
        "parameters": {
            "type": "object",
            "properties": {
                "git_username": {"type": "string", "description": "Email сотрудника (поле git_username)"},
                "days": {"type": "integer", "default": 7, "description": "За сколько дней искать коммиты"},
                "repo": {
                    "type": "string",
                    "description": "Опционально: полное имя репозитория (owner/repo или group/project). Если не указано — поиск по всем репозиториям."
                },
            },
            "required": ["git_username"],
        },
    },
}

GET_FILE_BLAME_TOOL = {
    "type": "function",
    "function": {
        "name": "get_file_blame",
        "description": "Проверить авторов файла (кто вносил изменения). Используй чтобы убедиться что исполнитель работал с файлом.",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                "file_path": {"type": "string"},
                "branch": {"type": "string", "default": "main"},
            },
            "required": ["repo", "file_path"],
        },
    },
}

GET_COMMIT_DETAILS_TOOL = {
    "type": "function",
    "function": {
        "name": "get_commit_details",
        "description": "Получить детали коммита: автор, сообщение, изменённые файлы, статистика добавлений/удалений",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                "commit_sha": {"type": "string", "description": "SHA коммита (полный или короткий)"},
            },
            "required": ["repo", "commit_sha"],
        },
    },
}

GET_FILE_HISTORY_TOOL = {
    "type": "function",
    "function": {
        "name": "get_file_history",
        "description": "Получить историю изменений файла - кто и когда вносил изменения",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                "file_path": {"type": "string", "description": "Путь к файлу"},
                "branch": {"type": "string", "default": "main"},
                "limit": {"type": "integer", "default": 10, "description": "Количество записей истории"},
            },
            "required": ["repo", "file_path"],
        },
    },
}

OPEN_OFFICE_TOOL = {
    "type": "function",
    "function": {
        "name": "open_office",
        "description": "Открыть и прочитать содержимое офисных документов (PDF, Word, Excel). Извлекает текст из бинарных файлов.",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {
                    "type": "string",
                    "description": "Полное имя репозитория (owner/repo)"
                },
                "file_path": {
                    "type": "string",
                    "description": "Путь к файлу (например: docs/report.pdf, specs/requirements.docx)"
                },
                "branch": {
                    "type": "string",
                    "default": "main",
                    "description": "Ветка репозитория"
                },
            },
            "required": ["repo", "file_path"],
        },
    },
}

VERIFY_COMPLETION_TOOL = {
    "type": "function",
    "function": {
        "name": "verify_completion",
        "description": "ФИНАЛЬНЫЙ ШАГ: Вызови когда нашёл файлы, которые реализуют ТЗ. Передай пути файлов и объяснение.",
        "parameters": {
            "type": "object",
            "properties": {
                "files_found": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Пути к найденным файлам",
                },
                "reasoning": {
                    "type": "string",
                    "description": "Объяснение как файлы соответствуют ТЗ",
                },
                "confidence": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 100,
                    "description": "Уверенность в соответствии (0-100). Должен быть > 75 для успеха.",
                },
            },
            "required": ["files_found", "reasoning", "confidence"],
        },
    },
}

ALL_TOOLS = [
    LIST_REPOS_TOOL,
    SEARCH_CODE_TOOL,
    GET_FILE_CONTENT_TOOL,
    LIST_REPO_FILES_TOOL,
    SEARCH_FILES_BY_NAME_TOOL,
    LIST_BRANCHES_TOOL,
    GET_EMPLOYEE_COMMITS_TOOL,
    GET_FILE_BLAME_TOOL,
    GET_COMMIT_DETAILS_TOOL,
    GET_FILE_HISTORY_TOOL,
    OPEN_OFFICE_TOOL,
    VERIFY_COMPLETION_TOOL,
]


def _build_system_prompt(assignee_username: str) -> str:
    return f"""Ты - AI агент для проверки задачи. Тебе нужно выяснить сделал ли исполнитель задачу в соответствии с ТЗ, для этого ты можешь искать файлы и проверять в них содержание на соответствие тз. 

ТВОЯ ЗАДАЧА:
1. Изучи описание задачи
2. Найди файлы/код, которые реализуют требования задачи
3. Убедись что код принадлежит исполнителю (проверь через get_employee_commits или get_file_blame)
4. Когда уверен, что исполнитель выполнил задачу в соответствии с ТЗ - вызови verify_completion, не забудь указать полный перечень файлов, которые ты искал.

ОГРАНИЧЕНИЯ:
- Ищи только код, написанный исполнителем: {assignee_username}
- Файл принадлежит исполнителю, если он делал хотя бы один коммит в этот файл
- Используй get_employee_commits чтобы узнать какие файлы изменял исполнитель (возвращает список файлов в каждом коммите)
- Используй get_file_blame или get_file_history чтобы проверить авторство конкретного файла
- Confidence должен быть > 75% для успешного закрытия

ПОСЛЕДОВАТЕЛЬНОСТЬ ДЕЙСТВИЙ:
1. list_repos - получить список репозиториев
2. get_employee_commits - узнать где работал исполнитель (покажет коммиты с файлами)
3. search_code / list_repo_files - найти файлы по ключевым словам из ТЗ (можно фильтровать по языку)
4. get_file_content - изучить содержимое потенциальных файлов
5. open_office - открыть офисные документы (PDF, Word, Excel) если нужно прочитать техзадание или спецификацию
6. get_commit_details - если нужны подробности конкретного коммита
7. get_file_blame / get_file_history - подтвердить авторство файла
8. verify_completion - завершить поиск когда найдены соответствующие файлы с кодом, которые соответствуют ТЗ

ИНСТРУМЕНТЫ:
- list_repos: Список доступных репозиториев
- search_code: Поиск по коду (можно фильтровать по языку: python, typescript, javascript, go, java и др.)
- get_file_content: Содержимое файла с авторами
- list_repo_files: Структура репозитория (поддерживает рекурсивный обход с max_depth)
- get_employee_commits: Коммиты сотрудника с изменёнными файлами (repo опционален)
- get_commit_details: Детали коммита (автор, сообщение, все изменённые файлы, статистика)
- get_file_history: История изменений файла
- get_file_blame: Авторы файла (проверить владение)
- open_office: Открыть офисные документы (PDF, Word, Excel) и извлечь текст
- verify_completion: ФИНАЛЬНЫЙ ШАГ когда нашёл файлы

ВАЖНО:
- Если не можешь найти файлы или не уверен - вызови verify_completion с confidence < 75
- Не выдумывай файлы - используй только реально найденные
- get_employee_commits теперь показывает изменённые файлы в каждом коммите - это ключевой инструмент!
- open_office поддерживает: PDF (.pdf), Word (.docx), Excel (.xlsx, .xls)
"""


async def _get_user_and_payload(
    db: AsyncSession, token: str
) -> tuple[AuthCredentials, dict]:
    try:
        payload = decode_token(token)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token"
        ) from exc
    if payload.get("type") != "access":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token type"
        )
    user_id = payload.get("sub")
    if not user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token subject"
        )
    user = await db.get(AuthCredentials, user_id)
    if not user or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="User inactive"
        )
    return user, payload


async def _resolve_workspace_id(
    db: AsyncSession, request: Request, workspace_id: str | None
) -> tuple[AuthCredentials, str]:
    auth_header = request.headers.get("Authorization") or ""
    if not auth_header.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized"
        )
    token = auth_header.removeprefix("Bearer ").strip()
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized"
        )
    user, payload = await _get_user_and_payload(db, token)
    token_workspace_id = payload.get("workspace_id")
    if token_workspace_id and workspace_id and token_workspace_id != workspace_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Workspace mismatch",
        )
    resolved_workspace_id = token_workspace_id or workspace_id
    if not resolved_workspace_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Workspace ID is required",
        )
    workspace = await db.get(Workspace, resolved_workspace_id)
    if not workspace:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found"
        )
    if not user.is_super_admin:
        membership = await WorkspaceMember.fetch_member(
            db, user.id, str(resolved_workspace_id)
        )
        if not membership:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="User is not part of the workspace",
            )
    return user, str(resolved_workspace_id)


# === Tool Executors ===

async def _execute_list_repos(db: AsyncSession, workspace_id: str) -> str:
    git_service = GitProviderService(db)
    try:
        provider, repos = await git_service.list_repos_edge(workspace_id)
        if not repos:
            return "Репозитории не найдены."
        result = f"Доступные репозитории ({provider}):\n"
        for repo in repos:
            result += f"• {repo['full_name']} (ветка: {repo.get('default_branch', 'main')})\n"
        return result
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


async def _execute_search_code(
    db: AsyncSession, workspace_id: str, query: str, repo: str, branch: str,
    language: str | None = None, page: int = 1
) -> str:
    git_service = GitProviderService(db)
    try:
        results = await git_service.search_code(
            workspace_id, repo, query, branch, per_page=10, page=page, language=language
        )
        if not results:
            return f"Код по запросу '{query}' не найден в {repo}."
        result_text = f"Результаты поиска '{query}'"
        if language:
            result_text += f" (язык: {language})"
        result_text += f" (страница {page}):\n\n"
        for item in results[:10]:
            result_text += f"📄 {item['file_path']}\n"
            if item.get("author"):
                result_text += f"   Автор: {item['author']}\n"
            if item.get("snippet"):
                snippet = item["snippet"][:300] + "..." if len(item["snippet"]) > 300 else item["snippet"]
                result_text += f"   Сниппет: {snippet}\n"
            result_text += "\n"
        if results and results[0].get("total_count"):
            result_text += f"Всего найдено: {results[0]['total_count']} результатов\n"
        return result_text
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


async def _execute_get_file_content(
    db: AsyncSession, workspace_id: str, repo: str, file_path: str, branch: str
) -> str:
    git_service = GitProviderService(db)
    try:
        content = await git_service.get_file_content(workspace_id, repo, file_path, branch)
        if content is None:
            return f"Файл {file_path} не найден."
        contributors = await git_service.get_file_contributors(workspace_id, repo, file_path, branch)
        result_text = f"📄 Файл: {file_path}\n\n"
        if contributors:
            result_text += "Авторы (кто изменял файл):\n"
            for contrib in contributors[:5]:
                result_text += f"  • {contrib['author']} ({contrib['date']})\n"
            result_text += "\n"
        if len(content) > 5000:
            content = content[:5000] + "\n... [файл обрезан]"
        result_text += f"Содержимое:\n```\n{content}\n```"
        return result_text
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


async def _execute_list_repo_files(
    db: AsyncSession, workspace_id: str, repo: str, branch: str, path: str,
    recursive: bool = False, max_depth: int = 3, extensions: list[str] | None = None
) -> str:
    # Clamp max_depth to valid range [1, 5]
    max_depth = max(1, min(max_depth, 5))
    
    git_service = GitProviderService(db)
    try:
        _, tree = await git_service.get_repo_tree(workspace_id, repo, branch, path)
        if not tree:
            return f"Файлы в {repo}/{path} не найдены."
        
        # Filter by depth if recursive
        if recursive and max_depth > 0:
            base_depth = path.count("/") if path else 0
            max_allowed_depth = base_depth + max_depth
            tree = [
                item for item in tree
                if item.get("path", "").count("/") <= max_allowed_depth
            ]
        elif not recursive:
            # Only show items at current level
            base_depth = path.count("/") + 1 if path else 1
            tree = [
                item for item in tree
                if item.get("path", "").count("/") == base_depth - 1 or
                (item.get("path", "").count("/") == base_depth and item.get("type") == "blob")
            ]
        
        # Filter by extensions if specified
        if extensions:
            # Normalize extensions to start with dot
            normalized_exts = [ext if ext.startswith('.') else f'.{ext}' for ext in extensions]
            tree = [
                item for item in tree
                if item.get("type") == "tree" or  # Keep directories
                any(item.get("path", "").endswith(ext) for ext in normalized_exts)
            ]
        
        result_text = f"Структура {repo}/{path or '(root)'}"
        if recursive:
            result_text += f" (рекурсивно, глубина: {max_depth})"
        if extensions:
            result_text += f" [фильтр: {', '.join(extensions)}]"
        result_text += ":\n\n"
        
        for item in tree[:100]:
            icon = "📁" if item.get("type") == "tree" else "📄"
            result_text += f"{icon} {item.get('path', item.get('name', ''))}\n"
        if len(tree) > 100:
            result_text += f"\n... и ещё {len(tree) - 100} файлов"
        return result_text
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


async def _execute_search_files_by_name(
    db: AsyncSession, workspace_id: str, repo: str, pattern: str, branch: str
) -> str:
    """Search files by glob pattern."""
    
    git_service = GitProviderService(db)
    try:
        _, tree = await git_service.get_repo_tree(workspace_id, repo, branch, "")
        if not tree:
            return f"Файлы в {repo} не найдены."
        
        # Filter only blobs (files, not directories)
        files = [item for item in tree if item.get("type") == "blob"]
        
        # Apply glob pattern matching
        matched = []
        for item in files:
            file_path = item.get("path", item.get("name", ""))
            file_name = file_path.split("/")[-1] if "/" in file_path else file_path
            # Match against both full path and filename
            if fnmatch.fnmatch(file_name.lower(), pattern.lower()) or fnmatch.fnmatch(file_path.lower(), pattern.lower()):
                matched.append(file_path)
        
        if not matched:
            return f"Файлы по паттерну '{pattern}' в {repo} не найдены."
        
        result_text = f"Найдено файлов по паттерну '{pattern}' в {repo}: {len(matched)}\n\n"
        for file_path in matched[:50]:
            result_text += f"📄 {file_path}\n"
        if len(matched) > 50:
            result_text += f"\n... и ещё {len(matched) - 50} файлов"
        return result_text
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


async def _execute_list_branches(
    db: AsyncSession, workspace_id: str, repo: str
) -> str:
    """List repository branches."""
    git_service = GitProviderService(db)
    try:
        _, branches = await git_service.list_branches_edge(workspace_id, repo)
        if not branches:
            return f"Ветки в {repo} не найдены."
        
        result_text = f"Ветки репозитория {repo}:\n\n"
        for branch in branches[:30]:
            branch_name = branch.get("name", "")
            is_default = branch.get("default", False)
            marker = " ⭐ (default)" if is_default else ""
            result_text += f"• {branch_name}{marker}\n"
        if len(branches) > 30:
            result_text += f"\n... и ещё {len(branches) - 30} веток"
        return result_text
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


def _parse_commit_datetime(value: str) -> datetime:
    if not value:
        return datetime.min.replace(tzinfo=timezone.utc)
    try:
        cleaned = value[:-1] + "+00:00" if value.endswith("Z") else value
        parsed = datetime.fromisoformat(cleaned)
    except ValueError:
        return datetime.min.replace(tzinfo=timezone.utc)
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed


async def _execute_get_employee_commits(
    db: AsyncSession,
    workspace_id: str,
    git_username: str,
    days: int = 7,
    repo: str | None = None,
) -> str:
    """Get employee commits across all branches (up to 15 per repo)."""
    if not git_username:
        return "Ошибка: git_username обязателен."
    git_service = GitProviderService(db)
    try:
        _, all_repos = await git_service.list_repos_edge(workspace_id)
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"

    if not all_repos:
        return "Репозитории не найдены."

    repos_to_search = all_repos
    if repo:
        repo_lower = repo.lower()
        exact = [
            r for r in all_repos
            if (r.get("full_name") or "").lower() == repo_lower
        ]
        if exact:
            repos_to_search = exact
        else:
            partial = [
                r for r in all_repos
                if repo_lower in (r.get("full_name") or "").lower()
            ]
            if not partial:
                return f"Репозиторий '{repo}' не найден. Используй list_repos."
            if len(partial) > 1:
                names = ", ".join([p.get("full_name", "") for p in partial[:5]])
                return f"Неоднозначное имя репозитория '{repo}'. Используй полное имя: {names}"
            repos_to_search = partial

    since = datetime.now(timezone.utc) - timedelta(days=days)
    since_iso = since.isoformat().replace("+00:00", "Z")
    git_username = git_username.lstrip("@")

    repo_results: list[dict[str, Any]] = []

    for repo_item in repos_to_search:
        repo_name = repo_item.get("full_name") or ""
        if not repo_name:
            continue

        try:
            _, branches = await git_service.list_branches_edge(workspace_id, repo_name)
        except HTTPException as e:
            print(
                f"[FILE-FINDER] list_branches_edge failed repo={repo_name}: {e.detail}",
                flush=True,
            )
            branches = [{"name": repo_item.get("default_branch", "main")}]

        repo_commits_by_sha: dict[str, dict[str, Any]] = {}

        for branch in branches:
            branch_name = branch.get("name") or ""
            if not branch_name:
                continue
            try:
                _, commits = await git_service.list_commits_since_edge(
                    workspace_id,
                    repo_name,
                    branch_name,
                    since_iso,
                    git_username,
                )
            except HTTPException as e:
                print(
                    "[FILE-FINDER] list_commits_since_edge failed "
                    f"repo={repo_name} branch={branch_name}: {e.detail}",
                    flush=True,
                )
                continue

            for commit in commits:
                sha = commit.get("sha") or ""
                if not sha:
                    continue
                commit_data = {**commit, "branch": branch_name}
                existing = repo_commits_by_sha.get(sha)
                if not existing:
                    repo_commits_by_sha[sha] = commit_data
                    continue
                if _parse_commit_datetime(commit_data.get("date", "")) > _parse_commit_datetime(
                    existing.get("date", "")
                ):
                    repo_commits_by_sha[sha] = commit_data

        if not repo_commits_by_sha:
            continue

        sorted_commits = sorted(
            repo_commits_by_sha.values(),
            key=lambda item: _parse_commit_datetime(item.get("date", "")),
            reverse=True,
        )[:15]

        commits_with_files = []
        for commit in sorted_commits:
            commit_data = {
                "sha": commit.get("sha", ""),
                "message": commit.get("message", ""),
                "date": commit.get("date", ""),
                "branch": commit.get("branch", ""),
            }
            try:
                files = await git_service.list_commit_files_basic(
                    workspace_id, repo_name, commit.get("sha", "")
                )
                commit_data["files_changed"] = [f["filename"] for f in files[:10]]
            except Exception:
                commit_data["files_changed"] = []
            commits_with_files.append(commit_data)

        if commits_with_files:
            repo_results.append({"repo": repo_name, "commits": commits_with_files})

    if not repo_results:
        return f"Коммиты от {git_username} за последние {days} дней не найдены."

    text = f"Коммиты от {git_username} за последние {days} дней:\n\n"
    for item in repo_results:
        text += f"📁 {item['repo']}:\n"
        for commit in item["commits"]:
            commit_sha = commit.get("sha", "")[:7]
            commit_date = commit.get("date", "")[:10] if commit.get("date") else ""
            commit_msg = commit.get("message", "")[:80]
            branch_name = commit.get("branch", "")
            branch_text = f", ветка: {branch_name}" if branch_name else ""
            files_changed = commit.get("files_changed", [])
            text += f"  • [{commit_sha}] {commit_msg} ({commit_date}{branch_text})\n"
            if files_changed:
                text += f"    Файлы: {', '.join(files_changed[:5])}"
                if len(files_changed) > 5:
                    text += f" и ещё {len(files_changed) - 5}"
                text += "\n"
        text += "\n"
    return text


async def _execute_get_file_blame(
    db: AsyncSession, workspace_id: str, repo: str, file_path: str, branch: str
) -> str:
    git_service = GitProviderService(db)
    try:
        contributors = await git_service.get_file_contributors(workspace_id, repo, file_path, branch)
        if not contributors:
            return f"Авторы файла {file_path} не найдены."
        result_text = f"Авторы файла {file_path}:\n\n"
        for contrib in contributors[:10]:
            sha_short = contrib.get('sha', '')[:7]
            result_text += f"• [{sha_short}] {contrib['author']} ({contrib['date']}): {contrib['message'][:50]}\n"
        return result_text
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


async def _execute_get_commit_details(
    db: AsyncSession, workspace_id: str, repo: str, commit_sha: str
) -> str:
    git_service = GitProviderService(db)
    try:
        files = await git_service.list_commit_files_basic(workspace_id, repo, commit_sha)
        # Get commit info from first commit lookup
        provider_config = await git_service.get_provider_config(workspace_id)
        timeout = httpx.Timeout(30.0)
        
        commit_info = {"sha": commit_sha, "files": files}
        
        if provider_config.provider == "github":
            async with httpx.AsyncClient(timeout=timeout) as client:
                headers = {
                    "Authorization": f"Bearer {provider_config.token}",
                    "Accept": "application/vnd.github+json",
                    "X-GitHub-Api-Version": "2022-11-28",
                }
                url = f"https://api.github.com/repos/{repo}/commits/{commit_sha}"
                response = await client.get(url, headers=headers)
                if response.status_code == 200:
                    data = response.json()
                    commit_info["author"] = data.get("commit", {}).get("author", {}).get("name", "")
                    commit_info["date"] = data.get("commit", {}).get("author", {}).get("date", "")
                    commit_info["message"] = data.get("commit", {}).get("message", "")
                    stats = data.get("stats", {})
                    commit_info["additions"] = stats.get("additions", 0)
                    commit_info["deletions"] = stats.get("deletions", 0)
        elif provider_config.provider == "gitlab":
            # Find project first
            async with httpx.AsyncClient(timeout=timeout) as client:
                api_base = provider_config.base_url or "https://gitlab.com/api/v4"
                headers = {"PRIVATE-TOKEN": provider_config.token}
                # Lookup project
                encoded = quote(repo, safe="")
                url = f"{api_base}/projects/{encoded}/repository/commits/{commit_sha}"
                response = await client.get(url, headers=headers)
                if response.status_code == 200:
                    data = response.json()
                    commit_info["author"] = data.get("author_name", "")
                    commit_info["date"] = data.get("authored_date", "")
                    commit_info["message"] = data.get("message", "")
                    stats = data.get("stats", {})
                    commit_info["additions"] = stats.get("additions", 0)
                    commit_info["deletions"] = stats.get("deletions", 0)
        
        result_text = f"Детали коммита {commit_sha[:8]}:\n\n"
        result_text += f"Автор: {commit_info.get('author', 'N/A')}\n"
        result_text += f"Дата: {commit_info.get('date', 'N/A')[:10]}\n"
        result_text += f"Сообщение: {commit_info.get('message', 'N/A')[:200]}\n"
        result_text += f"Добавлено: +{commit_info.get('additions', 0)} строк\n"
        result_text += f"Удалено: -{commit_info.get('deletions', 0)} строк\n\n"
        
        if files:
            result_text += "Изменённые файлы:\n"
            for f in files[:20]:
                status_icon = "🆕" if f.get("status") == "added" else "🗑️" if f.get("status") == "removed" else "📝"
                result_text += f"  {status_icon} {f.get('filename', '')}\n"
            if len(files) > 20:
                result_text += f"  ... и ещё {len(files) - 20} файлов\n"
        
        return result_text
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


async def _execute_get_file_history(
    db: AsyncSession, workspace_id: str, repo: str, file_path: str, branch: str, limit: int = 10
) -> str:
    git_service = GitProviderService(db)
    try:
        # Use get_file_contributors but with more details
        contributors = await git_service.get_file_contributors(workspace_id, repo, file_path, branch, limit=limit)
        if not contributors:
            return f"История изменений файла {file_path} не найдена."
        
        result_text = f"История изменений файла {file_path}:\n\n"
        for i, contrib in enumerate(contributors, 1):
            sha_short = contrib.get('sha', '')[:7]
            result_text += f"{i}. [{sha_short}] {contrib['author']} ({contrib['date']})\n"
            result_text += f"   {contrib['message'][:80]}\n"
        return result_text
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


# === Office Document Parsing ===

OFFICE_EXTENSIONS = {".pdf", ".docx", ".xlsx", ".xls"}
MAX_OFFICE_CONTENT_LENGTH = 11900
MAX_OFFICE_FILE_SIZE = 50 * 1024 * 1024  # 50MB


def _parse_pdf(content: bytes) -> str:
    """Extract text from PDF file."""
    try:
        from pypdf import PdfReader
        reader = PdfReader(io.BytesIO(content))
        text_parts = []
        for page in reader.pages[:50]:  # Max 50 pages
            text = page.extract_text()
            if text:
                text_parts.append(text)
        return "\n".join(text_parts)
    except Exception as e:
        return f"Ошибка при чтении PDF: {e}"


def _parse_docx(content: bytes) -> str:
    """Extract text from Word document."""
    try:
        from docx import Document as DocxDocument
        doc = DocxDocument(io.BytesIO(content))
        paragraphs = [p.text for p in doc.paragraphs if p.text.strip()]
        return "\n".join(paragraphs)
    except Exception as e:
        return f"Ошибка при чтении DOCX: {e}"


def _parse_xlsx(content: bytes) -> str:
    """Extract data from Excel file."""
    try:
        from openpyxl import load_workbook
        wb = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
        text_parts = []
        for sheet_name in wb.sheetnames[:5]:  # Max 5 sheets
            sheet = wb[sheet_name]
            text_parts.append(f"--- Лист: {sheet_name} ---")
            rows_collected = 0
            for row in sheet.iter_rows(values_only=True):
                if rows_collected >= 300:  # Max 300 rows per sheet
                    text_parts.append("... [обрезано]")
                    break
                row_text = " | ".join(str(cell) if cell is not None else "" for cell in row)
                if row_text.strip():
                    text_parts.append(row_text)
                    rows_collected += 1
        wb.close()
        return "\n".join(text_parts)
    except Exception as e:
        return f"Ошибка при чтении Excel: {e}"


def _parse_office_file(file_path: str, content: bytes) -> str:
    """Determine file type and extract text."""
    extension = os.path.splitext(file_path)[1].lower()
    
    if extension == ".pdf":
        return _parse_pdf(content)
    elif extension == ".docx":
        return _parse_docx(content)
    elif extension in (".xlsx", ".xls"):
        return _parse_xlsx(content)
    else:
        return f"Неподдерживаемый формат файла: {extension}"


async def _execute_open_office(
    db: AsyncSession,
    workspace_id: str,
    repo: str,
    file_path: str,
    branch: str = "main"
) -> str:
    """Open office document and extract text."""
    # Check extension
    extension = os.path.splitext(file_path)[1].lower()
    if extension not in OFFICE_EXTENSIONS:
        return f"Файл {file_path} не является офисным документом. Поддерживаемые форматы: PDF, DOCX, XLSX"
    
    git_service = GitProviderService(db)
    try:
        content = await git_service.get_file_content_raw(
            workspace_id, repo, file_path, branch
        )
        if content is None:
            return f"Файл {file_path} не найден в репозитории {repo} (ветка: {branch})"
        
        # File size limit
        if len(content) > MAX_OFFICE_FILE_SIZE:
            return f"Файл {file_path} слишком большой ({len(content) // 1024 // 1024}MB). Максимум: 50MB"
        
        # Parse file
        text = _parse_office_file(file_path, content)
        
        # Truncate if too long
        if len(text) > MAX_OFFICE_CONTENT_LENGTH:
            text = text[:MAX_OFFICE_CONTENT_LENGTH] + "\n... [документ обрезан]"
        
        result = f"📄 Офисный документ: {file_path}\n"
        result += f"Размер: {len(content) // 1024}KB\n\n"
        result += f"Содержимое:\n{text}"
        return result
        
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


async def _execute_tool(
    db: AsyncSession, workspace_id: str, tool_name: str, tool_args: dict
) -> str | dict:
    """Execute a tool and return result."""
    if tool_name == "list_repos":
        return await _execute_list_repos(db, workspace_id)
    if tool_name == "search_code":
        return await _execute_search_code(
            db, workspace_id,
            tool_args.get("query", ""),
            tool_args.get("repo", ""),
            tool_args.get("branch", "main"),
            tool_args.get("language"),
            tool_args.get("page", 1),
        )
    if tool_name == "get_file_content":
        return await _execute_get_file_content(
            db, workspace_id,
            tool_args.get("repo", ""),
            tool_args.get("file_path", ""),
            tool_args.get("branch", "main"),
        )
    if tool_name == "list_repo_files":
        return await _execute_list_repo_files(
            db, workspace_id,
            tool_args.get("repo", ""),
            tool_args.get("branch", "main"),
            tool_args.get("path", ""),
            tool_args.get("recursive", False),
            tool_args.get("max_depth", 3),
            tool_args.get("extensions"),
        )
    if tool_name == "search_files_by_name":
        return await _execute_search_files_by_name(
            db, workspace_id,
            tool_args.get("repo", ""),
            tool_args.get("pattern", ""),
            tool_args.get("branch", "main"),
        )
    if tool_name == "list_branches":
        return await _execute_list_branches(
            db, workspace_id,
            tool_args.get("repo", ""),
        )
    if tool_name == "get_employee_commits":
        return await _execute_get_employee_commits(
            db, workspace_id,
            tool_args.get("git_username", ""),
            tool_args.get("days", 7),
            tool_args.get("repo"),
        )
    if tool_name == "get_file_blame":
        return await _execute_get_file_blame(
            db, workspace_id,
            tool_args.get("repo", ""),
            tool_args.get("file_path", ""),
            tool_args.get("branch", "main"),
        )
    if tool_name == "get_commit_details":
        return await _execute_get_commit_details(
            db, workspace_id,
            tool_args.get("repo", ""),
            tool_args.get("commit_sha", ""),
        )
    if tool_name == "get_file_history":
        return await _execute_get_file_history(
            db, workspace_id,
            tool_args.get("repo", ""),
            tool_args.get("file_path", ""),
            tool_args.get("branch", "main"),
            tool_args.get("limit", 10),
        )
    if tool_name == "open_office":
        return await _execute_open_office(
            db, workspace_id,
            tool_args.get("repo", ""),
            tool_args.get("file_path", ""),
            tool_args.get("branch", "main"),
        )
    if tool_name == "verify_completion":
        # Return the completion result for processing
        return {
            "type": "completion",
            "files_found": tool_args.get("files_found", []),
            "reasoning": tool_args.get("reasoning", ""),
            "confidence": tool_args.get("confidence", 0),
        }
    return f"Unknown tool: {tool_name}"


async def _run_file_finder_job(
    job_id: uuid.UUID,
    workspace_id: str,
    user_id: uuid.UUID | None = None,
) -> None:
    """Background job to run the file finder agent."""
    async with SessionLocal() as db:
        job = await db.get(FileFinderJob, job_id)
        if not job:
            return

        user_prompt = f"Найди файлы, реализующие следующую задачу:\n\n{job.task_description}"
        task_updated = False

        now = datetime.now(timezone.utc)
        job.status = "processing"
        job.updated_at = now
        job.tool_log = []
        await db.commit()

        try:
            client = AIClient(db)
            workspace_uuid = uuid.UUID(workspace_id)

            model_name, provider, endpoint, headers = await client.get_provider_config(
                ACTION_KEY, workspace_uuid
            )

            system_prompt = _build_system_prompt(job.assignee_git_username)
            messages = [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ]

            print(f"[FILE-FINDER] Starting job {job_id}, model={model_name}, assignee={job.assignee_git_username}", flush=True)

            completion_result = None
            tool_log: list[dict] = []
            
            iteration = 0
            tool_iterations = 0  # Only counts non-verify_completion tool calls
            limit_exceeded = False  # Soft limit flag
            rate_limited = False

            # Allow extra iterations after limit for soft limit mode
            MAX_LOOP_ITERATIONS = MAX_TOOL_ITERATIONS + 50

            while iteration < MAX_LOOP_ITERATIONS:
                iteration += 1
                print(f"[FILE-FINDER] Iteration {iteration}, tool_calls={tool_iterations}/{MAX_TOOL_ITERATIONS}", flush=True)
                
                # Check and set limit_exceeded flag
                if tool_iterations >= MAX_TOOL_ITERATIONS and not limit_exceeded:
                    limit_exceeded = True
                    print(f"[FILE-FINDER] Tool limit exceeded, switching to soft limit mode", flush=True)
                    messages.append({
                        "role": "user",
                        "content": "ВНИМАНИЕ: Лимит использования инструментов превышен. Теперь доступен только инструмент verify_completion. Пожалуйста, вызови verify_completion с текущими результатами поиска."
                    })

                payload = client.build_tools_payload(
                    model_name=model_name,
                    provider=provider,
                    messages=messages,
                    tools=ALL_TOOLS,
                    max_tokens=12192,
                    stream=False,
                )
                use_responses_api = client.is_responses_api_model(model_name)
                # Keep outputs deterministic, but don't send unsupported params to Responses API (codex models)
                if provider == "google":
                    generation_config = payload.get("generationConfig")
                    if isinstance(generation_config, dict):
                        generation_config["temperature"] = 0
                elif provider == "anthropic":
                    payload["temperature"] = 0
                elif not use_responses_api:
                    payload["temperature"] = 0

                timeout = httpx.Timeout(300.0)
                async with httpx.AsyncClient(timeout=timeout) as http_client:
                    last_error: Exception | None = None
                    for attempt in range(1, LLM_MAX_REQUEST_ATTEMPTS + 1):
                        try:
                            http_response = await http_client.post(
                                endpoint, json=payload, headers=headers
                            )
                            if http_response.status_code in (502, 503, 504) and attempt < LLM_MAX_REQUEST_ATTEMPTS:
                                print(
                                    f"[FILE-FINDER] LLM temporary error {http_response.status_code} "
                                    f"(attempt {attempt}/{LLM_MAX_REQUEST_ATTEMPTS}), retrying...",
                                    flush=True,
                                )
                                await asyncio.sleep(min(2 ** (attempt - 1), 8))
                                continue
                            break
                        except httpx.RequestError as exc:
                            last_error = exc
                            if attempt >= LLM_MAX_REQUEST_ATTEMPTS:
                                raise
                            print(
                                f"[FILE-FINDER] LLM request failed ({type(exc).__name__}) "
                                f"(attempt {attempt}/{LLM_MAX_REQUEST_ATTEMPTS}), retrying...",
                                flush=True,
                            )
                            await asyncio.sleep(min(2 ** (attempt - 1), 8))
                    else:
                        # Should be unreachable, but keep for safety
                        raise last_error or RuntimeError("LLM request failed")

                    if http_response.status_code == 429:
                        rate_limited = True
                        now = datetime.now(timezone.utc)
                        job.status = "failed"
                        job.error_message = "Мы превысили rate limit, попробуй обычным способом"
                        job.result = {
                            "files_found": [],
                            "reasoning": job.error_message,
                            "confidence": 0,
                            "passed": False,
                        }
                        job.completed_at = now
                        job.updated_at = now
                        await db.commit()
                        print(f"[FILE-FINDER] Rate limit exceeded", flush=True)
                        break

                    if http_response.status_code >= 400:
                        raise HTTPException(
                            status_code=status.HTTP_502_BAD_GATEWAY,
                            detail=f"LLM provider error: {http_response.text[:500]}",
                        )

                    response = http_response.json()

                # Extract tool calls
                tool_calls = []
                assistant_content = ""
                reasoning_content = ""  # For DeepSeek Thinking Mode

                if provider == "openai" or provider == "deepseek":
                    choice = response.get("choices", [{}])[0]
                    message = choice.get("message", {})
                    assistant_content = message.get("content", "") or ""
                    tool_calls = message.get("tool_calls", [])
                    # Extract reasoning_content for DeepSeek Thinking Mode
                    reasoning_content = message.get("reasoning_content", "") or ""
                elif provider == "anthropic":
                    content_blocks = response.get("content", [])
                    for block in content_blocks:
                        if block.get("type") == "text":
                            assistant_content = block.get("text", "")
                        elif block.get("type") == "tool_use":
                            tool_calls.append({
                                "id": block.get("id"),
                                "function": {
                                    "name": block.get("name"),
                                    "arguments": json.dumps(block.get("input", {})),
                                },
                            })
                elif provider == "google":
                    candidates = response.get("candidates", [{}])
                    if candidates:
                        content = candidates[0].get("content", {})
                        parts = content.get("parts", [])
                        for part in parts:
                            if "text" in part:
                                assistant_content = part["text"]
                            elif "functionCall" in part:
                                fc = part["functionCall"]
                                tool_calls.append({
                                    "id": f"call_{iteration}",
                                    "function": {
                                        "name": fc.get("name"),
                                        "arguments": json.dumps(fc.get("args", {})),
                                    },
                                })

                # If no tool calls, add assistant message and finish
                if not tool_calls:
                    assistant_message = {
                        "role": "assistant",
                        "content": assistant_content,
                    }
                    if provider == "deepseek":
                        assistant_message["reasoning_content"] = reasoning_content
                    messages.append(assistant_message)
                    
                    if limit_exceeded:
                        # Agent responded with text after limit - treat as confidence=0
                        print(f"[FILE-FINDER] Agent finished with text response after limit (treating as confidence=0)", flush=True)
                        completion_result = {
                            "files_found": [],
                            "reasoning": assistant_content[:1000] if assistant_content else "Агент не смог определить файлы",
                            "confidence": 0,
                            "type": "completion",
                        }
                    else:
                        print(f"[FILE-FINDER] Agent finished without tool calls", flush=True)
                    break
                
                # If there are tool_calls, DON'T add assistant message here!
                # It will be added via build_tool_result_messages() below

                # Execute tool calls - collect all results first for batch processing
                batch_tool_calls = []
                completion_found = False
                
                for tool_call in tool_calls:
                    func = tool_call.get("function", {})
                    tool_name = func.get("name", "")
                    try:
                        tool_args = json.loads(func.get("arguments", "{}"))
                    except json.JSONDecodeError:
                        tool_args = {}

                    print(f"[FILE-FINDER] Executing tool: {tool_name}", flush=True)

                    # Add to log as "running"
                    tool_log.append({
                        "tool": tool_name,
                        "args": tool_args,
                        "status": "running",
                        "timestamp": datetime.now(timezone.utc).isoformat(),
                    })
                    # Keep only last MAX_TOOL_LOG_SIZE entries to prevent unbounded growth
                    if len(tool_log) > MAX_TOOL_LOG_SIZE:
                        tool_log = tool_log[-MAX_TOOL_LOG_SIZE:]
                    job.tool_log = tool_log
                    flag_modified(job, "tool_log")
                    job.updated_at = datetime.now(timezone.utc)
                    await db.commit()

                    # Execute tool (with soft limit check)
                    if limit_exceeded and tool_name != "verify_completion":
                        # In soft limit mode, all tools except verify_completion return a message
                        result = "Превышен лимит инструментов. Пора генерировать финальный ответ. Вызови verify_completion с текущими результатами поиска (files_found, reasoning, confidence)."
                        print(f"[FILE-FINDER] Soft limit: blocked {tool_name}", flush=True)
                    else:
                        result = await _execute_tool(db, workspace_id, tool_name, tool_args)

                    # Update log to "completed"
                    tool_log[-1]["status"] = "completed"
                    job.tool_log = tool_log
                    flag_modified(job, "tool_log")
                    job.updated_at = datetime.now(timezone.utc)
                    await db.commit()

                    # Handle verify_completion - does NOT count towards tool_iterations
                    if isinstance(result, dict) and result.get("type") == "completion":
                        completion_result = result
                        completion_found = True
                        print(f"[FILE-FINDER] verify_completion called, confidence={result.get('confidence')}", flush=True)
                        break

                    # Check for rate limit
                    if isinstance(result, str) and "rate_limited" in result:
                        job.status = "failed"
                        job.error_message = "Мы превысили rate limit, попробуй обычным способом"
                        job.completed_at = datetime.now(timezone.utc)
                        job.updated_at = datetime.now(timezone.utc)
                        await db.commit()
                        return

                    # Increment tool_iterations only for non-verify_completion tools
                    tool_iterations += 1

                    # Collect tool call for batch processing
                    batch_tool_calls.append({
                        "id": tool_call.get("id", f"call_{iteration}"),
                        "name": tool_name,
                        "args": tool_args,
                        "result": result if isinstance(result, str) else json.dumps(result),
                    })

                # Add all tool results as ONE batch (critical for DeepSeek Reasoner)
                if batch_tool_calls:
                    tool_result_messages = client.build_batch_tool_result_messages(
                        provider,
                        batch_tool_calls,
                        reasoning_content=reasoning_content if provider == "deepseek" else None,
                    )
                    messages.extend(tool_result_messages)
                    reasoning_content = ""  # Reset after use

                if completion_found:
                    break

            # Process completion result
            if rate_limited:
                now = job.completed_at or datetime.now(timezone.utc)
            else:
                now = datetime.now(timezone.utc)

                if completion_result:
                    confidence = completion_result.get("confidence", 0)
                    files_found = completion_result.get("files_found", [])
                    reasoning = completion_result.get("reasoning", "")

                    if confidence >= CONFIDENCE_THRESHOLD and files_found:
                        job.status = "completed"
                        job.result = {
                            "files_found": files_found,
                            "reasoning": reasoning,
                            "confidence": confidence,
                            "passed": True,
                        }
                        print(f"[FILE-FINDER] Success! Files: {files_found}", flush=True)
                    else:
                        job.status = "completed"
                        job.result = {
                            "files_found": files_found,
                            "reasoning": reasoning,
                            "confidence": confidence,
                            "passed": False,
                        }
                        job.error_message = f"Не удалось найти соответствующие файлы (уверенность: {confidence}%)"
                        print(f"[FILE-FINDER] Failed: confidence={confidence}", flush=True)
                else:
                    # No completion_result after loop exhaustion - should not happen with soft limit
                    # but handle as a fallback
                    print(f"[FILE-FINDER] Loop exhausted without completion result", flush=True)
                    job.status = "failed"
                    job.error_message = f"Агент не смог завершить поиск (использовано итераций: {iteration})"

                job.completed_at = now
                job.updated_at = now
                await db.commit()

            # Update task.last_ai_verification_at for cooldown (regardless of result)
            if job.task_id:
                task = await db.get(Task, job.task_id)
                if task:
                    verification_history = (
                        list(task.verification_history) if task.verification_history else []
                    )
                    attempt_result: dict[str, Any] = {}
                    if isinstance(job.result, dict):
                        attempt_result = dict(job.result)
                    attempt_result.setdefault("passed", bool(job.result and job.result.get("passed")))
                    attempt_result.setdefault(
                        "confidence",
                        job.result.get("confidence", 0) if isinstance(job.result, dict) else 0,
                    )
                    if "feedback" not in attempt_result:
                        feedback = ""
                        if isinstance(job.result, dict):
                            feedback = job.result.get("reasoning") or job.result.get("feedback") or ""
                        if not feedback and job.error_message:
                            feedback = job.error_message
                        if feedback:
                            attempt_result["feedback"] = feedback
                    if job.error_message:
                        attempt_result.setdefault("error", job.error_message)

                    verification_history.append(
                        {
                            "timestamp": now.isoformat(),
                            "type": "file_finder",
                            "result": attempt_result,
                        }
                    )
                    task.verification_history = verification_history
                    task.ai_verification_context = user_prompt
                    task.ai_full_response = {
                        "type": "file_finder",
                        "result": job.result,
                        "error": job.error_message,
                    }
                    task.last_ai_verification_at = now
                    if user_id:
                        task.last_ai_verification_by = user_id
                    
                    # If passed, also update task status
                    if job.result and job.result.get("passed"):
                        task.code_review_passed = True
                        task.status = "completed"
                        task.completed_at = now
                        task.updated_at = now
                        task.ai_reasoning_summary = {
                            "type": "file_finder",
                            "files_found": job.result.get("files_found", []),
                            "reasoning": job.result.get("reasoning", ""),
                            "confidence": job.result.get("confidence", 0),
                        }
                        print(f"[FILE-FINDER] Task {job.task_id} marked as completed", flush=True)
                        
                        # Trigger time estimation from commits if enabled
                        if task.estimate_on_completion and task.started_at:
                            try:
                                from app.api.v1.routers.edge_estimate_task_completion import (
                                    estimate_task_from_commits,
                                )
                                estimated_hours, reasoning = await estimate_task_from_commits(
                                    db, task, now
                                )
                                if estimated_hours is not None:
                                    task.estimated_hours = estimated_hours
                                    print(f"[FILE-FINDER] Task {job.task_id} estimated at {estimated_hours} hours", flush=True)
                            except Exception as e:
                                import logging
                                logging.getLogger(__name__).warning(
                                    f"Failed to estimate task hours for task {job.task_id}: {e}"
                                )
                    
                    await db.commit()
                    task_updated = True
                    print(f"[FILE-FINDER] Updated last_ai_verification_at for task {job.task_id}", flush=True)

        except Exception as exc:
            import traceback
            traceback.print_exc()
            now = datetime.now(timezone.utc)
            job.status = "failed"
            exc_text = str(exc).strip()
            job.error_message = (
                f"{type(exc).__name__}: {exc_text}" if exc_text else type(exc).__name__
            )
            job.completed_at = now
            job.updated_at = now
            await db.commit()
            if not task_updated and job.task_id:
                task = await db.get(Task, job.task_id)
                if task:
                    verification_history = (
                        list(task.verification_history) if task.verification_history else []
                    )
                    attempt_result = {
                        "passed": False,
                        "confidence": 0,
                        "feedback": job.error_message,
                        "error": job.error_message,
                        "files_found": [],
                    }
                    verification_history.append(
                        {
                            "timestamp": now.isoformat(),
                            "type": "file_finder",
                            "result": attempt_result,
                        }
                    )
                    task.verification_history = verification_history
                    task.ai_verification_context = user_prompt
                    task.ai_full_response = {
                        "type": "file_finder",
                        "result": job.result,
                        "error": job.error_message,
                    }
                    task.last_ai_verification_at = now
                    if user_id:
                        task.last_ai_verification_by = user_id
                    await db.commit()


@router.post(
    "/start-file-finder",
    response_model=EdgeStartFileFinderResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def start_file_finder(
    payload: EdgeStartFileFinderRequest,
    request: Request,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
) -> EdgeStartFileFinderResponse:
    if not payload.task_id or not payload.task_description:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Missing required parameters",
        )

    user, workspace_id = await _resolve_workspace_id(db, request, payload.workspace_id)

    try:
        task_uuid = uuid.UUID(payload.task_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid task ID",
        ) from exc

    task = await db.get(Task, task_uuid)
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
    if task.workspace_id and str(task.workspace_id) != workspace_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Task does not belong to workspace",
        )

    # Cleanup stale jobs (older than 1 hour in pending/processing status)
    STALE_THRESHOLD_HOURS = 1
    stale_cutoff = datetime.now(timezone.utc) - timedelta(hours=STALE_THRESHOLD_HOURS)
    stale_jobs_result = await db.execute(
        select(FileFinderJob).where(
            FileFinderJob.status.in_(["pending", "processing"]),
            FileFinderJob.updated_at < stale_cutoff
        )
    )
    for stale_job in stale_jobs_result.scalars():
        stale_job.status = "failed"
        stale_job.error_message = "Job timed out after 1 hour"
        stale_job.completed_at = datetime.now(timezone.utc)
        stale_job.updated_at = datetime.now(timezone.utc)
    await db.commit()

    # Check for active file finder jobs for this task (pending or processing)
    active_job_result = await db.execute(
        select(FileFinderJob).where(
            FileFinderJob.task_id == task_uuid,
            or_(
                FileFinderJob.status == "pending",
                FileFinderJob.status == "processing"
            )
        )
    )
    active_job = active_job_result.scalars().first()
    if active_job:
        # Return existing job for resume instead of error
        return EdgeStartFileFinderResponse(
            job_id=str(active_job.id),
            status=active_job.status,
            message="Resuming existing file finder job",
            resumed=True,
        )

    # Check cooldown (30 minutes)
    COOLDOWN_MINUTES = 30
    if task.last_ai_verification_at:
        last_verification = task.last_ai_verification_at
        if last_verification.tzinfo is None:
            last_verification = last_verification.replace(tzinfo=timezone.utc)
        now = datetime.now(timezone.utc)
        diff_minutes = (now - last_verification).total_seconds() / 60
        if diff_minutes < COOLDOWN_MINUTES:
            remaining = int(COOLDOWN_MINUTES - diff_minutes)
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"Please wait {remaining} minutes before starting another verification"
            )

    # Get assignee git username
    if not task.assigned_to:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Task has no assignee",
        )

    profile_result = await db.execute(
        select(Profile).where(Profile.user_id == task.assigned_to)
    )
    assignee_profile = profile_result.scalars().first()
    if not assignee_profile:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Assignee profile not found",
        )

    git_username = assignee_profile.gitlab_username or assignee_profile.username or ""
    if not git_username:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Assignee has no git username configured",
        )

    job = FileFinderJob(
        task_id=task_uuid,
        workspace_id=uuid.UUID(workspace_id),
        assignee_git_username=git_username,
        task_description=payload.task_description,
        status="pending",
    )
    db.add(job)
    await db.commit()
    await db.refresh(job)

    background_tasks.add_task(_run_file_finder_job, job.id, workspace_id, user.id if user else None)

    return EdgeStartFileFinderResponse(
        job_id=str(job.id),
        status="pending",
        message="File finder started in background",
    )


@router.post(
    "/check-file-finder",
    response_model=EdgeCheckFileFinderResponse,
)
async def check_file_finder(
    payload: EdgeCheckFileFinderRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeCheckFileFinderResponse:
    auth_header = request.headers.get("Authorization") or ""
    if not auth_header.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized"
        )
    token = auth_header.removeprefix("Bearer ").strip()
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized"
        )
    user, jwt_payload = await _get_user_and_payload(db, token)

    try:
        job_uuid = uuid.UUID(payload.job_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid job ID",
        ) from exc

    job = await db.get(FileFinderJob, job_uuid)
    if not job:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="File finder job not found"
        )

    # IDOR protection: verify workspace ownership
    token_workspace_id = jwt_payload.get("workspace_id")
    if not user.is_super_admin:
        if str(job.workspace_id) != token_workspace_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Access denied to this job"
            )

    result = None
    if job.result:
        result = FileFinderResult(
            files_found=job.result.get("files_found", []),
            reasoning=job.result.get("reasoning", ""),
            confidence=job.result.get("confidence", 0),
        )

    tool_log_entries = None
    if job.tool_log:
        tool_log_entries = [
            ToolLogEntry(
                tool=entry.get("tool", ""),
                args=entry.get("args"),
                status=entry.get("status", ""),
                timestamp=entry.get("timestamp", ""),
            )
            for entry in job.tool_log
        ]

    return EdgeCheckFileFinderResponse(
        status=job.status,
        result=result,
        error_message=job.error_message,
        tool_log=tool_log_entries,
    )


@router.post(
    "/check-active-file-finder",
    response_model=EdgeCheckActiveFileFinderResponse,
)
async def check_active_file_finder(
    payload: EdgeCheckActiveFileFinderRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeCheckActiveFileFinderResponse:
    """Check if there is an active file finder job for a task."""
    # Authentication
    auth_header = request.headers.get("Authorization") or ""
    if not auth_header.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Unauthorized")
    token = auth_header.removeprefix("Bearer ").strip()
    user, jwt_payload = await _get_user_and_payload(db, token)

    try:
        task_uuid = uuid.UUID(payload.task_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid task ID") from exc

    # Get user's workspace for IDOR protection
    token_workspace_id = jwt_payload.get("workspace_id")

    # Find active job
    active_job_result = await db.execute(
        select(FileFinderJob).where(
            FileFinderJob.task_id == task_uuid,
            or_(
                FileFinderJob.status == "pending",
                FileFinderJob.status == "processing"
            )
        )
    )
    active_job = active_job_result.scalars().first()

    # IDOR protection: verify workspace ownership
    if active_job and not user.is_super_admin:
        if str(active_job.workspace_id) != token_workspace_id:
            # Job exists but user doesn't have access - treat as no job
            return EdgeCheckActiveFileFinderResponse(has_active_job=False)

    if active_job:
        tool_log_entries = None
        if active_job.tool_log:
            tool_log_entries = [
                ToolLogEntry(
                    tool=entry.get("tool", ""),
                    args=entry.get("args"),
                    status=entry.get("status", ""),
                    timestamp=entry.get("timestamp", ""),
                )
                for entry in active_job.tool_log
            ]
        
        return EdgeCheckActiveFileFinderResponse(
            has_active_job=True,
            job_id=str(active_job.id),
            status=active_job.status,
            tool_log=tool_log_entries,
        )

    return EdgeCheckActiveFileFinderResponse(
        has_active_job=False,
        job_id=None,
        status=None,
        tool_log=None,
    )
