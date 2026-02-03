from __future__ import annotations

import io
import json
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, AsyncGenerator

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile, status
from fastapi.responses import StreamingResponse
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

import httpx

from app.core.config import settings
from app.core.deps import get_db
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.profile import Profile
from app.db.models.task import Task
from app.db.models.user_role import UserRole
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.edge_creation_space import (
    ConfirmTaskRequest,
    CreationSpaceChatRequest,
    MemoryItem,
    TaskPreview,
    UploadedFileInfo,
    UploadFilesResponse,
)
from app.services.ai_client import AIClient
from app.services.git_providers import GitProviderService
from app.services import tasks as tasks_service
from app.services.push_notifications import send_push_notification

router = APIRouter(prefix="/edge", tags=["edge-creation-space"])

ACTION_KEY = "creation_space"
MAX_TOKENS = 10096
MAX_TOOL_ITERATIONS = 50
MAX_FILE_SIZE = 50 * 1024 * 1024  # 50MB
MAX_FILES_PER_UPLOAD = 10
SESSION_TTL_HOURS = 2
MAX_FILE_CONTENT_CHARS = 8000

# In-memory storage for pending task confirmations (in production use Redis)
_pending_confirmations: dict[str, dict[str, Any]] = {}

# In-memory storage for uploaded files per session
# Structure: {session_id: {file_id: {filename, content, size, uploaded_at}}}
_uploaded_files: dict[str, dict[str, dict[str, Any]]] = {}

# === TOOLS ===

LIST_EMPLOYEES_TOOL = {
    "type": "function",
    "function": {
        "name": "list_employees",
        "description": "Получить список сотрудников (исключая администраторов) с их должностями и количеством открытых задач",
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
                "user_id": {
                    "type": "string",
                    "description": "UUID сотрудника из результата list_employees (формат: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx). ВАЖНО: Сначала вызови list_employees!",
                },
                "status": {
                    "type": "string",
                    "enum": ["pending", "in_progress", "completed", "all"],
                    "default": "all",
                },
                "limit": {"type": "integer", "default": 10},
            },
            "required": ["user_id"],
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
                "query": {
                    "type": "string",
                    "description": "Поисковый запрос (функции, классы, паттерны)",
                },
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
                "path": {
                    "type": "string",
                    "default": "",
                    "description": "Путь к директории",
                },
            },
            "required": ["repo"],
        },
    },
}

CREATE_TASK_TOOL = {
    "type": "function",
    "function": {
        "name": "create_task",
        "description": "Подготовить задачу для создания. ВАЖНО: Требуется подтверждение пользователя! Сначала вызови list_employees чтобы получить UUID исполнителя.",
        "parameters": {
            "type": "object",
            "properties": {
                "title": {"type": "string"},
                "description": {
                    "type": "string",
                    "description": "Markdown описание задачи",
                },
                "assigned_to": {
                    "type": "string",
                    "description": "UUID исполнителя из результата list_employees (формат: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx). НИКОГДА не используй placeholder типа 'user_1'!",
                },
                "priority": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 10,
                    "default": 5,
                },
                "deadline": {
                    "type": "string",
                    "description": "ISO дата дедлайна (опционально)",
                },
            },
            "required": ["title", "description", "assigned_to"],
        },
    },
}

SEARCH_DOCUMENTATION_TOOL = {
    "type": "function",
    "function": {
        "name": "search_documentation",
        "description": "Семантический поиск по всей документации проекта, которая по текстовому запросу дает нужную информацию, если она имеется",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": "Поисковый запрос по документации",
                }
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
                "user_id": {
                    "type": "string",
                    "description": "UUID сотрудника из list_employees (опционально). Используй только реальные UUID!",
                },
            },
            "required": ["query"],
        },
    },
}

WEB_SEARCH_TOOL = {
    "type": "function",
    "function": {
        "name": "web_search",
        "description": "Поиск актуальной информации в интернете (grounding)",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Поисковый запрос"}
            },
            "required": ["query"],
        },
    },
}

SAVE_TO_MEMORY_TOOL = {
    "type": "function",
    "function": {
        "name": "save_to_memory",
        "description": "Сохранить важную информацию для использования в дальнейшем анализе. Используй после получения больших результатов поиска или важных данных, чтобы сохранить ключевые выводы.",
        "parameters": {
            "type": "object",
            "properties": {
                "category": {
                    "type": "string",
                    "enum": [
                        "architecture",
                        "employee_expertise",
                        "file_structure",
                        "code_pattern",
                        "dependency",
                    ],
                },
                "key": {"type": "string", "description": "Короткий идентификатор"},
                "summary": {
                    "type": "string",
                    "description": "Краткое описание до 200 символов",
                },
                "related_files": {"type": "array", "items": {"type": "string"}},
                "related_employees": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["category", "key", "summary"],
        },
    },
}

LIST_REPOS_TOOL = {
    "type": "function",
    "function": {
        "name": "list_repos",
        "description": "Получить список всех доступных репозиториев для workspace. ВЫЗОВИ ПЕРЕД search_code, get_file_content или list_repo_files чтобы узнать правильные имена репозиториев в формате owner/repo.",
        "parameters": {"type": "object", "properties": {}, "required": []},
    },
}

GET_EMPLOYEE_COMMITS_TOOL = {
    "type": "function",
    "function": {
        "name": "get_employee_commits",
        "description": "Получить коммиты сотрудника по всем веткам (до 15 коммитов на репозиторий). Можно ограничить одним репозиторием через repo.",
        "parameters": {
            "type": "object",
            "properties": {
                "git_username": {
                    "type": "string",
                    "description": "Email сотрудника (из list_employees поле git_username)",
                },
                "days": {
                    "type": "integer",
                    "default": 7,
                    "description": "За сколько дней искать коммиты (по умолчанию 7)",
                },
                "repo": {
                    "type": "string",
                    "description": "Опционально: полное имя репозитория (owner/repo или group/project). Если не указано — поиск по всем репозиториям.",
                },
            },
            "required": ["git_username"],
        },
    },
}

VIEW_USER_FILES_TOOL = {
    "type": "function",
    "function": {
        "name": "view_user_files",
        "description": "Просмотреть файлы, которые пользователь загрузил в чат. Можно получить список файлов или содержимое конкретного файла. Используй для анализа прикреплённых документов.",
        "parameters": {
            "type": "object",
            "properties": {
                "file_id": {
                    "type": "string",
                    "description": "ID файла для просмотра содержимого. Если не указан, вернёт список всех загруженных файлов.",
                },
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


def _is_valid_uuid(value: str) -> bool:
    """Check if string is a valid UUID."""
    try:
        uuid.UUID(value)
        return True
    except (ValueError, TypeError):
        return False


import re

def _is_corrupted_text(text: str) -> bool:
    """Detect hex-encoded or corrupted text from LLM hallucination.
    
    Patterns detected:
    - Sequences of hex pairs separated by spaces: "3f40383c35404b 343b4f 3e473540353438"
    - High ratio of hex-like characters vs normal letters
    """
    if not text or len(text) < 10:
        return False
    
    # Pattern: sequences of hex pairs separated by spaces (e.g., "3f40 343b 3e47")
    hex_pattern = r'([0-9a-f]{2,}\s+){3,}'
    if re.search(hex_pattern, text.lower()):
        return True
    
    # High ratio of hex-like characters vs normal letters
    hex_chars = sum(1 for c in text.lower() if c in '0123456789abcdef ')
    # Count Cyrillic and Latin letters excluding hex letters
    alpha_chars = sum(1 for c in text if c.isalpha() and c.lower() not in 'abcdef')
    
    if len(text) > 20 and hex_chars > len(text) * 0.6 and alpha_chars < len(text) * 0.2:
        return True
    
    return False


def _build_system_prompt(memory: list[MemoryItem] | None, session_id: str | None = None) -> str:
    memory_section = ""
    if memory:
        memory_section = "\n\n=== ТВОИ ЗАМЕТКИ ИЗ АНАЛИЗА ===\n"
        for item in memory:
            memory_section += f"[{item.category}] {item.key}: {item.summary}\n"
            if item.related_files:
                memory_section += f"  Файлы: {', '.join(item.related_files)}\n"
            if item.related_employees:
                memory_section += f"  Сотрудники: {', '.join(item.related_employees)}\n"

    # Check for uploaded files
    files_section = ""
    if session_id and session_id in _uploaded_files:
        files = _uploaded_files[session_id]
        if files:
            files_section = "\n\n=== ЗАГРУЖЕННЫЕ ПОЛЬЗОВАТЕЛЕМ ФАЙЛЫ ===\n"
            files_section += "Пользователь прикрепил файлы к чату. Используй view_user_files чтобы просмотреть их содержимое.\n"
            for fid, info in files.items():
                files_section += f"• [{fid}] {info['filename']} ({info['size'] // 1024}KB)\n"

    return f"""Ты - ассистент для руководителей и администраторов.
Твоя задача - помочь сформулировать и распределить задачи между сотрудниками.

КРИТИЧЕСКИ ВАЖНО - UUID СОТРУДНИКОВ:
- Для get_employee_tasks, create_task, search_old_tasks ВСЕГДА используй РЕАЛЬНЫЕ UUID сотрудников
- UUID выглядит как: c7930894-3bbf-4fef-939a-9e09f933bba0 (36 символов с дефисами)
- НИКОГДА не используй placeholder значения типа "user_1", "employee_id", "john" и т.д.
- ПЕРЕД созданием задачи или получением задач сотрудника ОБЯЗАТЕЛЬНО вызови list_employees
- list_employees вернёт список с реальными UUID в поле "ID" и git_username для git-операций

ПРАВИЛА:
- Общайся простым языком, избегай технических терминов
- Для создания задачи используй create_task - пользователь сам подтвердит через кнопку в интерфейсе
- Учитывай загрузку сотрудников (количество открытых задач)
- Учитывай должность сотрудника при назначении задачи
- Анализируй код проекта для понимания архитектуры
- Используй историю задач для понимания стиля и специализации
- После получения больших результатов используй save_to_memory
- При ошибке rate limit от GitHub/GitLab - сообщи пользователю и предложи подождать 1-2 минуты
- Чтобы быстро разобраться в архитектуре, можно использовать семантический поиск. Это самый простой вариант
- Если пользователь загрузил файлы, ОБЯЗАТЕЛЬНО используй view_user_files для их анализа

ДОСТУПНЫЕ ИНСТРУМЕНТЫ:
- list_employees: Список сотрудников с загрузкой и git_username (ВЫЗОВИ ПЕРВЫМ!)
- get_employee_tasks: Задачи конкретного сотрудника (требует UUID из list_employees)
- list_repos: Список доступных репозиториев (ВЫЗОВИ ПЕРЕД git-инструментами!)
- get_employee_commits: Коммиты сотрудника по репозиториям/веткам (git_username из list_employees, repo опционален)
- search_code: Поиск по коду (требует repo из list_repos!)
- get_file_content: Содержимое файла с авторами (требует repo из list_repos!)
- list_repo_files: Структура репозитория (требует repo из list_repos!)
- create_task: Создание задачи (требует UUID из list_employees!)
- search_documentation: Поиск по документации проекта
- web_search: Поиск в интернете (grounding)
- search_old_tasks: Поиск по завершённым задачам (user_id опционален, но должен быть UUID)
- save_to_memory: Сохранить важную информацию для анализа
- view_user_files: Просмотреть загруженные пользователем файлы (PDF, Word, Excel, текст)

СТИЛЬ И ДЕТАЛИЗАЦИЯ ЗАДАЧ:
- Пиши ПОДРОБНЫЕ и КОНКРЕТНЫЕ задачи с чёткими шагами выполнения
- ПЕРЕД созданием задачи ОБЯЗАТЕЛЬНО изучи архитектуру проекта через инструменты:
  * list_repo_files - структура проекта и модули
  * search_code - найди связанный код и паттерны
  * get_file_content - изучи конкретные файлы для понимания стиля кода
  * search_documentation - найди документацию по архитектуре
- В описании задачи УКАЗЫВАЙ:
  * Какие файлы/модули нужно изменить или создать
  * Какие функции/классы затронуты
  * Конкретные шаги реализации с учётом существующей архитектуры
  * Связи с другими частями системы
  * Примеры кода или ссылки на аналогичные решения в проекте
- Посмотри на существующие задачи через search_old_tasks или get_employee_tasks для понимания стиля
- Задача должна быть достаточно детальной, чтобы разработчик мог сразу приступить к работе без дополнительных вопросов
{memory_section}{files_section}"""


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
    # Check admin role
    if not user.is_super_admin:
        membership = await WorkspaceMember.fetch_member(
            db, user.id, str(resolved_workspace_id)
        )
        if not membership:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="User is not part of the workspace",
            )
        if membership.role.value != "admin":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Admin access required",
            )
    return user, str(resolved_workspace_id)


# === TOOL EXECUTION ===


async def _execute_list_employees(
    db: AsyncSession, workspace_id: str
) -> str:
    """List non-admin employees with their task counts."""
    # Get all members of the workspace
    stmt = (
        select(
            WorkspaceMember.user_id,
            WorkspaceMember.role,
            Profile.username,
            Profile.full_name,
            Profile.job_title,
            Profile.gitlab_username,
        )
        .join(Profile, Profile.user_id == WorkspaceMember.user_id)
        .where(WorkspaceMember.workspace_id == workspace_id)
    )
    result = await db.execute(stmt)
    members = result.mappings().all()

    employees = []
    for member in members:
        # Skip admins
        if member["role"].value == "admin":
            continue

        # Count open tasks
        task_count_stmt = (
            select(func.count())
            .select_from(Task)
            .where(
                Task.workspace_id == workspace_id,
                Task.assigned_to == member["user_id"],
                Task.status.in_(["pending", "in_progress"]),
            )
        )
        task_count_result = await db.execute(task_count_stmt)
        open_tasks = task_count_result.scalar_one() or 0

        # Get recent task titles
        recent_tasks_stmt = (
            select(Task.title)
            .where(
                Task.workspace_id == workspace_id,
                Task.assigned_to == member["user_id"],
            )
            .order_by(Task.created_at.desc())
            .limit(5)
        )
        recent_result = await db.execute(recent_tasks_stmt)
        recent_titles = [row[0] for row in recent_result.fetchall()]

        # Use gitlab_username if available, otherwise fallback to username
        git_username = member["gitlab_username"] or member["username"] or ""

        employees.append(
            {
                "user_id": str(member["user_id"]),
                "username": member["username"] or "",
                "full_name": member["full_name"] or "",
                "job_title": member["job_title"] or "Не указана",
                "git_username": git_username,
                "open_tasks_count": open_tasks,
                "recent_tasks": recent_titles,
            }
        )

    if not employees:
        return "Сотрудники (не-администраторы) не найдены."

    result_text = "Список сотрудников:\n\n"
    for emp in employees:
        result_text += f"• {emp['full_name']} (@{emp['username']})\n"
        result_text += f"  ID: {emp['user_id']}\n"
        result_text += f"  Должность: {emp['job_title']}\n"
        result_text += f"  Git username: {emp['git_username']}\n"
        result_text += f"  Открытых задач: {emp['open_tasks_count']}\n"
        if emp["recent_tasks"]:
            result_text += f"  Последние задачи: {', '.join(emp['recent_tasks'][:3])}\n"
        result_text += "\n"

    return result_text


async def _execute_list_repos(
    db: AsyncSession, workspace_id: str
) -> str:
    """List all available repositories for workspace."""
    git_service = GitProviderService(db)
    try:
        provider, repos = await git_service.list_repos_edge(workspace_id)

        if not repos:
            return "Репозитории не найдены. Проверьте настройки Git-провайдера."

        result = f"Доступные репозитории ({provider}):\n"
        result += "ВАЖНО: Для других git-инструментов используй полное имя (full_name)!\n\n"
        for repo in repos:
            result += f"• {repo['full_name']}  <-- используй это имя\n"
            if repo.get("description"):
                result += f"  Описание: {repo['description']}\n"
            result += f"  Ветка по умолчанию: {repo.get('default_branch', 'main')}\n\n"

        return result
    except HTTPException as e:
        if e.status_code == 404:
            return "Git-провайдер не настроен для этого workspace."
        elif e.status_code in (403, 429):
            return "Превышен лимит запросов к Git API. Подождите 1-2 минуты."
        return f"Ошибка при получении репозиториев: {e.detail}"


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
    """Get commits by employee across all branches (up to 15 per repo)."""
    if not git_username:
        return "Ошибка: git_username обязателен. Используй list_employees чтобы получить git_username сотрудника."

    git_service = GitProviderService(db)

    try:
        _, repos = await git_service.list_repos_edge(workspace_id)
    except HTTPException as e:
        if e.status_code == 404:
            return "Git-провайдер не настроен для этого workspace."
        if e.status_code in (403, 429):
            return "Превышен лимит запросов к Git API. Подождите 1-2 минуты."
        return f"Ошибка получения репозиториев: {e.detail}"

    if not repos:
        return "Репозитории не найдены."

    repos_to_search = repos
    if repo:
        repo_lower = repo.lower()
        exact = [
            r for r in repos
            if (r.get("full_name") or "").lower() == repo_lower
        ]
        if exact:
            repos_to_search = exact
        else:
            partial = [
                r for r in repos
                if repo_lower in (r.get("full_name") or "").lower()
            ]
            if not partial:
                return (
                    f"Репозиторий '{repo}' не найден. "
                    "Используй list_repos чтобы получить точное имя."
                )
            if len(partial) > 1:
                names = ", ".join([p.get("full_name", "") for p in partial[:5]])
                return (
                    f"Неоднозначное имя репозитория '{repo}'. "
                    f"Используй полное имя из list_repos: {names}"
                )
            repos_to_search = partial

    since = datetime.now(timezone.utc) - timedelta(days=days)
    since_iso = since.isoformat().replace("+00:00", "Z")
    git_username = git_username.lstrip("@")

    results: list[dict[str, Any]] = []

    for repo_item in repos_to_search:
        repo_name = repo_item.get("full_name") or ""
        if not repo_name:
            continue

        try:
            _, branches = await git_service.list_branches_edge(workspace_id, repo_name)
        except HTTPException:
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
            except HTTPException:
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

        results.append(
            {
                "repo": repo_name,
                "commits": sorted_commits,
            }
        )

    if not results:
        return f"Коммиты от {git_username} за последние {days} дней не найдены."

    text = f"Коммиты от {git_username} за последние {days} дней:\n\n"
    for item in results:
        text += f"📁 {item['repo']}:\n"
        for commit in item["commits"]:
            commit_date = commit.get("date", "")[:10] if commit.get("date") else ""
            commit_msg = commit.get("message", "")[:80]
            commit_sha = commit.get("sha", "")[:7]
            branch_name = commit.get("branch", "")
            branch_text = f", ветка: {branch_name}" if branch_name else ""
            text += f"  • [{commit_sha}] {commit_msg} ({commit_date}{branch_text})\n"
        text += "\n"

    return text


async def _execute_get_employee_tasks(
    db: AsyncSession, workspace_id: str, user_id: str, task_status: str, limit: int
) -> str:
    """Get tasks for a specific employee."""
    # Validate UUID
    if not _is_valid_uuid(user_id):
        return f"Ошибка: '{user_id}' не является валидным UUID. Сначала вызови list_employees чтобы получить реальные ID сотрудников (формат UUID: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx)."
    
    stmt = (
        select(Task)
        .where(Task.workspace_id == workspace_id, Task.assigned_to == user_id)
        .order_by(Task.created_at.desc())
        .limit(limit)
    )
    if task_status and task_status != "all":
        stmt = stmt.where(Task.status == task_status)

    result = await db.execute(stmt)
    tasks = result.scalars().all()

    if not tasks:
        return f"Задачи для сотрудника {user_id} не найдены."

    result_text = f"Задачи сотрудника ({len(tasks)} шт.):\n\n"
    for task in tasks:
        result_text += f"• [{task.status}] {task.title}\n"
        result_text += f"  Приоритет: {task.priority}/10\n"
        if task.deadline:
            result_text += f"  Дедлайн: {task.deadline.isoformat()}\n"
        if task.description:
            desc_preview = task.description[:200] + "..." if len(task.description) > 200 else task.description
            result_text += f"  Описание: {desc_preview}\n"
        result_text += "\n"

    return result_text


async def _execute_search_code(
    db: AsyncSession, workspace_id: str, query: str, repo: str, branch: str
) -> str:
    """Search code in repository."""
    import logging
    logger = logging.getLogger(__name__)
    logger.info(f"search_code called with repo='{repo}', query='{query}', branch='{branch}'")
    git_service = GitProviderService(db)
    try:
        results = await git_service.search_code(workspace_id, repo, query, branch)
        fuzzy_msg = git_service.get_fuzzy_match_message()
        
        if not results:
            prefix = f"{fuzzy_msg}\n\n" if fuzzy_msg else ""
            return f"{prefix}Код по запросу '{query}' не найден в репозитории {repo}."

        result_text = ""
        if fuzzy_msg:
            result_text = f"{fuzzy_msg}\n\n"
        
        result_text += f"Результаты поиска '{query}':\n\n"
        for item in results[:10]:  # Limit to 10 results
            result_text += f"📄 {item['file_path']}\n"
            if item.get("author"):
                result_text += f"   Автор: {item['author']}\n"
            if item.get("snippet"):
                snippet = item["snippet"][:300] + "..." if len(item.get("snippet", "")) > 300 else item.get("snippet", "")
                result_text += f"   Сниппет: {snippet}\n"
            result_text += "\n"

        return result_text
    except HTTPException as e:
        if e.status_code == 404:
            return f"Репозиторий '{repo}' не найден. Используй list_repos чтобы получить список доступных репозиториев."
        elif e.status_code in (403, 429):
            return json.dumps({
                "error": "rate_limited",
                "message": "Превышен лимит запросов к GitHub/GitLab API. Подождите 1-2 минуты и попробуйте снова."
            })
        else:
            return f"Ошибка при поиске кода в репозитории: {e.detail}"


async def _execute_get_file_content(
    db: AsyncSession, workspace_id: str, repo: str, file_path: str, branch: str
) -> str:
    """Get file content with contributor info."""
    git_service = GitProviderService(db)
    try:
        content = await git_service.get_file_content(workspace_id, repo, file_path, branch)
        fuzzy_msg = git_service.get_fuzzy_match_message()
        
        if content is None:
            prefix = f"{fuzzy_msg}\n\n" if fuzzy_msg else ""
            return f"{prefix}Файл {file_path} не найден."

        # Get contributors
        contributors = await git_service.get_file_contributors(workspace_id, repo, file_path, branch)

        result_text = ""
        if fuzzy_msg:
            result_text = f"{fuzzy_msg}\n\n"
        
        result_text += f"📄 Файл: {file_path}\n\n"
        if contributors:
            result_text += "Авторы:\n"
            for contrib in contributors[:5]:
                result_text += f"  • {contrib['author']} ({contrib['date']}): {contrib['message'][:50]}\n"
            result_text += "\n"

        # Limit content to avoid context overflow
        if len(content) > 5000:
            content = content[:5000] + "\n\n... [файл обрезан, используй save_to_memory для сохранения важной информации]"

        result_text += f"Содержимое:\n```\n{content}\n```"
        return result_text
    except HTTPException as e:
        if e.status_code == 404:
            return f"Репозиторий '{repo}' или файл '{file_path}' не найден. Используй list_repos и list_repo_files для проверки."
        elif e.status_code in (403, 429):
            return json.dumps({
                "error": "rate_limited",
                "message": "Превышен лимит запросов к GitHub/GitLab API. Подождите 1-2 минуты и попробуйте снова."
            })
        else:
            return f"Ошибка при получении файла: {e.detail}"


async def _execute_list_repo_files(
    db: AsyncSession, workspace_id: str, repo: str, branch: str, path: str
) -> str:
    """List repository files."""
    import logging
    logger = logging.getLogger(__name__)
    logger.info(f"list_repo_files called with repo='{repo}', branch='{branch}', path='{path}'")
    git_service = GitProviderService(db)
    try:
        _, tree = await git_service.get_repo_tree(workspace_id, repo, branch, path)
        fuzzy_msg = git_service.get_fuzzy_match_message()
        
        if not tree:
            prefix = f"{fuzzy_msg}\n\n" if fuzzy_msg else ""
            return f"{prefix}Файлы в {repo}/{path} не найдены."

        result_text = ""
        if fuzzy_msg:
            result_text = f"{fuzzy_msg}\n\n"
        
        result_text += f"Структура {repo}/{path or '(root)'}:\n\n"
        for item in tree[:50]:  # Limit to 50 items
            icon = "📁" if item.get("type") == "tree" else "📄"
            result_text += f"{icon} {item.get('path', item.get('name', ''))}\n"

        if len(tree) > 50:
            result_text += f"\n... и ещё {len(tree) - 50} файлов"

        return result_text
    except HTTPException as e:
        if e.status_code == 404:
            return f"Репозиторий '{repo}' или путь '{path}' не найден. Используй list_repos для проверки доступных репозиториев."
        elif e.status_code in (403, 429):
            return json.dumps({
                "error": "rate_limited",
                "message": "Превышен лимит запросов к GitHub/GitLab API. Подождите 1-2 минуты и попробуйте снова."
            })
        else:
            return f"Ошибка при получении списка файлов: {e.detail}"


async def _execute_create_task(
    db: AsyncSession, workspace_id: str, args: dict
) -> tuple[str, dict | None]:
    """Prepare task for confirmation."""
    # Validate required parameters
    required_fields = ["title", "description", "assigned_to"]
    missing = [f for f in required_fields if f not in args or not args[f]]
    if missing:
        return (
            f"Ошибка: отсутствуют обязательные параметры: {', '.join(missing)}. "
            "Сначала вызови list_employees чтобы получить UUID исполнителя, "
            "затем укажи title, description и assigned_to.",
            None
        )
    
    title = args["title"]
    description = args["description"]
    
    # Check for corrupted/hex-encoded text
    if _is_corrupted_text(title) or _is_corrupted_text(description):
        return (
            "Ошибка: текст задачи выглядит повреждённым (содержит hex-данные вместо обычного текста). "
            "Пожалуйста, сгенерируй title и description заново на русском языке, используя обычные слова.",
            None
        )
    
    user_id = args["assigned_to"]

    # Validate UUID
    if not _is_valid_uuid(user_id):
        return f"Ошибка: '{user_id}' не является валидным UUID. Сначала вызови list_employees чтобы получить реальные ID сотрудников (формат UUID: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx).", None

    # Get user info
    profile = await db.execute(
        select(Profile).where(Profile.user_id == user_id)
    )
    user = profile.scalars().first()

    if not user:
        return "Сотрудник с указанным ID не найден.", None

    confirmation_id = str(uuid.uuid4())

    preview = TaskPreview(
        title=args["title"],
        description=args["description"],
        assigned_to=user_id,
        assigned_to_name=user.full_name or user.username or "Unknown",
        assigned_to_job_title=user.job_title,
        priority=args.get("priority", 5),
        deadline=args.get("deadline"),
    )

    # Store for confirmation
    _pending_confirmations[confirmation_id] = {
        "preview": preview.model_dump(),
        "workspace_id": workspace_id,
    }

    return json.dumps({
        "status": "awaiting_confirmation",
        "confirmation_id": confirmation_id,
        "message": "Задача подготовлена. Ожидаю подтверждения пользователя.",
    }), {
        "type": "task_confirmation",
        "confirmation_id": confirmation_id,
        "task_preview": preview.model_dump(),
    }


async def _execute_search_documentation(
    db: AsyncSession, workspace_id: str, query: str, client: AIClient
) -> str:
    """Semantic search in documentation."""
    workspace_uuid = uuid.UUID(workspace_id)

    embedding = await client.embed_text(
        action_key=ACTION_KEY,
        workspace_id=workspace_uuid,
        input_text=query,
    )
    embedding_literal = "[" + ", ".join(str(value) for value in embedding) + "]"

    semantic_query = text(
        """
        SELECT
            de.file_path,
            de.content,
            1 - (de.embedding <=> (:query_embedding_text)::vector) AS similarity
        FROM documentation_embeddings de
        WHERE 1 - (de.embedding <=> (:query_embedding_text)::vector) > :match_threshold
          AND de.workspace_id = :workspace_id
        ORDER BY de.embedding <=> (:query_embedding_text)::vector
        LIMIT :match_count
        """
    )

    result = await db.execute(
        semantic_query,
        {
            "query_embedding_text": embedding_literal,
            "match_threshold": 0,
            "match_count": 10,
            "workspace_id": workspace_uuid,
        },
    )
    matches = result.mappings().all()

    if not matches:
        return "Документы по запросу не найдены."

    docs_context = "\n---\n".join(
        [
            f"\nДокумент ({row['file_path']}):\n{row['content']}\n"
            for row in matches
        ]
    )
    return docs_context


async def _execute_search_old_tasks(
    db: AsyncSession, workspace_id: str, query: str, user_id: str | None
) -> str:
    """Search in completed tasks."""
    # Validate UUID if provided
    if user_id and not _is_valid_uuid(user_id):
        return f"Ошибка: '{user_id}' не является валидным UUID. Используй list_employees чтобы получить реальные ID сотрудников (формат UUID: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx)."
    
    stmt = (
        select(Task)
        .where(
            Task.workspace_id == workspace_id,
            Task.status == "completed",
        )
        .order_by(Task.completed_at.desc())
        .limit(20)
    )
    if user_id:
        stmt = stmt.where(Task.assigned_to == user_id)

    result = await db.execute(stmt)
    tasks = result.scalars().all()

    if not tasks:
        return "Завершённые задачи не найдены."

    # Simple keyword matching (in production use vector search)
    query_lower = query.lower()
    matching_tasks = [
        t for t in tasks
        if query_lower in (t.title or "").lower() or query_lower in (t.description or "").lower()
    ]

    if not matching_tasks:
        matching_tasks = tasks[:10]

    result_text = f"Найдено задач: {len(matching_tasks)}\n\n"
    for task in matching_tasks[:10]:
        result_text += f"• {task.title}\n"
        if task.description:
            desc_preview = task.description[:150] + "..." if len(task.description) > 150 else task.description
            result_text += f"  Описание: {desc_preview}\n"
        if task.completed_at:
            result_text += f"  Завершено: {task.completed_at.strftime('%Y-%m-%d')}\n"
        result_text += "\n"

    return result_text


async def _execute_web_search(query: str, workspace_id: str, db: AsyncSession) -> str:
    """Web search using OpenAI Chat Completions API with web_search_options."""
    from app.db.models.workspace_secret import WorkspaceSecret
    
    # Get OpenAI API key from workspace secrets
    result = await db.execute(
        select(WorkspaceSecret).where(
            WorkspaceSecret.workspace_id == workspace_id,
            WorkspaceSecret.secret_key == "OPENAI_KEY",
        )
    )
    secret = result.scalars().first()
    api_key = secret.secret_value if secret else None
    
    # Fallback to environment variable
    if not api_key:
        import os
        api_key = os.getenv("OPENAI_KEY")
    
    if not api_key:
        return "Web search недоступен: не настроен OPENAI_KEY в секретах workspace."
    
    try:
        async with httpx.AsyncClient(timeout=60.0) as client:
            response = await client.post(
                "https://api.openai.com/v1/chat/completions",
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                },
                json={
                    "model": "gpt-4o-search-preview",
                    "web_search_options": {},
                    "messages": [
                        {
                            "role": "user",
                            "content": f"Search the web and provide a comprehensive summary for: {query}"
                        }
                    ],
                },
            )
            
            if response.status_code == 401:
                return "Web search недоступен: неверный OPENAI_KEY."
            if response.status_code == 429:
                return "Web search: превышен лимит запросов OpenAI API. Попробуйте позже."
            if response.status_code != 200:
                return f"Web search ошибка: HTTP {response.status_code} - {response.text[:200]}"
            
            data = response.json()
            
            # Extract response from Chat Completions API
            choices = data.get("choices", [])
            if not choices:
                return f"Web search по запросу '{query}' не вернул результатов."
            
            output_text = choices[0].get("message", {}).get("content", "")
            
            if not output_text:
                return f"Web search по запросу '{query}' не вернул результатов."
            
            return f"Результаты web search для '{query}':\n\n{output_text}"
            
    except httpx.TimeoutException:
        return "Web search: превышено время ожидания ответа от OpenAI API."
    except Exception as e:
        return f"Web search ошибка: {str(e)}"


def _execute_save_to_memory(args: dict) -> tuple[str, dict]:
    """Save information to memory."""
    memory_item = MemoryItem(
        category=args["category"],
        key=args["key"],
        summary=args["summary"][:200],  # Limit summary length
        related_files=args.get("related_files"),
        related_employees=args.get("related_employees"),
    )
    return (
        f"Сохранено в память: [{memory_item.category}] {memory_item.key}",
        {"type": "memory_saved", "item": memory_item.model_dump()},
    )


def _execute_view_user_files(session_id: str | None, file_id: str | None = None) -> str:
    """View uploaded files or get specific file content."""
    if not session_id or session_id not in _uploaded_files:
        return "Пользователь не загружал файлы в этот чат."
    
    session_files = _uploaded_files[session_id]
    
    if not session_files:
        return "Пользователь не загружал файлы в этот чат."
    
    if file_id:
        file_info = session_files.get(file_id)
        if not file_info:
            return f"Файл с ID {file_id} не найден."
        
        content = file_info["content"]
        # Limit to MAX_FILE_CONTENT_CHARS characters
        if len(content) > MAX_FILE_CONTENT_CHARS:
            content = content[:MAX_FILE_CONTENT_CHARS] + "\n... [содержимое обрезано]"
        
        return f"""📄 Файл: {file_info['filename']}
Размер: {file_info['size'] // 1024}KB

Содержимое:
{content}"""
    
    # Return list of all files
    result = "📎 Загруженные пользователем файлы:\n\n"
    for fid, info in session_files.items():
        preview = info["content"][:200] + "..." if len(info["content"]) > 200 else info["content"]
        result += f"• [{fid}] {info['filename']} ({info['size'] // 1024}KB)\n"
        result += f"  Превью: {preview}\n\n"
    
    return result


async def _execute_tool(
    db: AsyncSession,
    workspace_id: str,
    client: AIClient,
    tool_name: str,
    tool_args: dict,
    session_id: str | None = None,
) -> tuple[str, dict | None]:
    """Execute a tool and return result + optional event."""
    if tool_name == "list_employees":
        return await _execute_list_employees(db, workspace_id), None

    if tool_name == "list_repos":
        return await _execute_list_repos(db, workspace_id), None

    if tool_name == "get_employee_commits":
        result = await _execute_get_employee_commits(
            db,
            workspace_id,
            tool_args.get("git_username", ""),
            tool_args.get("days", 7),
            tool_args.get("repo"),
        )
        return result, None

    if tool_name == "get_employee_tasks":
        result = await _execute_get_employee_tasks(
            db,
            workspace_id,
            tool_args.get("user_id", ""),
            tool_args.get("status", "all"),
            tool_args.get("limit", 10),
        )
        return result, None

    if tool_name == "search_code":
        result = await _execute_search_code(
            db,
            workspace_id,
            tool_args.get("query", ""),
            tool_args.get("repo", ""),
            tool_args.get("branch", "main"),
        )
        return result, None

    if tool_name == "get_file_content":
        result = await _execute_get_file_content(
            db,
            workspace_id,
            tool_args.get("repo", ""),
            tool_args.get("file_path", ""),
            tool_args.get("branch", "main"),
        )
        return result, None

    if tool_name == "list_repo_files":
        result = await _execute_list_repo_files(
            db,
            workspace_id,
            tool_args.get("repo", ""),
            tool_args.get("branch", "main"),
            tool_args.get("path", ""),
        )
        return result, None

    if tool_name == "create_task":
        return await _execute_create_task(db, workspace_id, tool_args)

    if tool_name == "search_documentation":
        result = await _execute_search_documentation(
            db, workspace_id, tool_args.get("query", ""), client
        )
        return result, None

    if tool_name == "search_old_tasks":
        result = await _execute_search_old_tasks(
            db,
            workspace_id,
            tool_args.get("query", ""),
            tool_args.get("user_id"),
        )
        return result, None

    if tool_name == "web_search":
        result = await _execute_web_search(tool_args.get("query", ""), workspace_id, db)
        return result, None

    if tool_name == "save_to_memory":
        return _execute_save_to_memory(tool_args)

    if tool_name == "view_user_files":
        result = _execute_view_user_files(
            session_id,
            tool_args.get("file_id"),
        )
        return result, None

    return f"Unknown tool: {tool_name}", None


async def _stream_with_tools(
    db: AsyncSession,
    workspace_uuid: uuid.UUID,
    client: AIClient,
    initial_messages: list[dict],
    memory: list[MemoryItem] | None,
    session_id: str | None = None,
) -> AsyncGenerator[str, None]:
    """Stream chat with tool calling support."""
    model_name, provider, endpoint, headers = await client.get_provider_config(
        ACTION_KEY, workspace_uuid
    )

    messages = initial_messages.copy()
    workspace_id = str(workspace_uuid)
    use_responses_api = client.is_responses_api_model(model_name)

    print(f"[CREATION-SPACE] Starting tool loop, model={model_name}, provider={provider}, use_responses_api={use_responses_api}", flush=True)

    for iteration in range(MAX_TOOL_ITERATIONS):
        print(f"[CREATION-SPACE] Iteration {iteration + 1}/{MAX_TOOL_ITERATIONS}", flush=True)
        print(f"[CREATION-SPACE] Messages count: {len(messages)}", flush=True)
        
        payload = client.build_tools_payload(
            model_name=model_name,
            provider=provider,
            messages=messages,
            tools=ALL_TOOLS,
            max_tokens=MAX_TOKENS,
            stream=True,
        )
        
        # Set temperature=0 for deterministic outputs
        payload["temperature"] = 0
        
        # Log payload for debugging
        if use_responses_api:
            input_items = payload.get("input", [])
            print(f"[CREATION-SPACE] Responses API input items: {len(input_items)}", flush=True)
            for i, item in enumerate(input_items[-5:]):  # Last 5 items
                item_type = item.get("type", item.get("role", "unknown"))
                print(f"[CREATION-SPACE]   Item {len(input_items) - 5 + i}: {item_type}", flush=True)

        if provider == "google":
            # Google doesn't support streaming with tools well
            payload.pop("stream", None)
            timeout = httpx.Timeout(300.0)
            async with httpx.AsyncClient(timeout=timeout) as http_client:
                response = await http_client.post(endpoint, json=payload, headers=headers)
                if response.status_code >= 400:
                    error_text = response.text
                    print(f"[CREATION-SPACE] Google API error {response.status_code}: {error_text}", flush=True)
                    yield f"data: {json.dumps({'type': 'error', 'content': f'API error: {error_text[:500]}'})}\n\n"
                    return
                data = response.json()

            candidates = data.get("candidates", [])
            if not candidates:
                yield f"data: {json.dumps({'type': 'error', 'content': 'No response'})}\n\n"
                return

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

                yield f"data: {json.dumps({'type': 'tool_call', 'name': tool_name, 'query': tool_args.get('query', '')})}\n\n"

                result, event = await _execute_tool(
                    db, workspace_id, client, tool_name, tool_args, session_id
                )

                if event:
                    yield f"data: {json.dumps(event)}\n\n"

                yield f"data: {json.dumps({'type': 'tool_result', 'name': tool_name, 'success': 'error' not in result.lower()})}\n\n"

                tool_result_messages = client.build_tool_result_messages(
                    provider, f"call_{iteration}", tool_name, tool_args, result
                )
                messages.extend(tool_result_messages)
                continue
            else:
                for chunk in text_content.split(". "):
                    if chunk.strip():
                        yield f"data: {json.dumps({'type': 'content', 'content': chunk + '. '})}\n\n"
                yield "data: [DONE]\n\n"
                return

        elif use_responses_api:
            # OpenAI Responses API streaming (for gpt-5.1-codex-max)
            async for event_str in _stream_responses_api(
                db, workspace_id, client, endpoint, headers, payload, messages, iteration, session_id
            ):
                if event_str == "__CONTINUE__":
                    break  # Continue to next iteration with updated messages
                elif event_str == "__DONE__":
                    return
                else:
                    yield event_str
            else:
                # No break occurred, stream completed
                yield "data: [DONE]\n\n"
                return

        else:
            # OpenAI / DeepSeek / Anthropic Chat Completions streaming
            timeout = httpx.Timeout(300.0)
            async with httpx.AsyncClient(timeout=timeout) as http_client:
                async with http_client.stream("POST", endpoint, json=payload, headers=headers) as response:
                    if response.status_code >= 400:
                        error_body = await response.aread()
                        error_text = error_body.decode("utf-8", errors="replace")
                        print(f"[CREATION-SPACE] API error {response.status_code}: {error_text}", flush=True)
                        yield f"data: {json.dumps({'type': 'error', 'content': f'API error: {error_text[:500]}'})}\n\n"
                        return

                    tool_calls_in_progress: dict[int, dict] = {}
                    text_content = ""
                    reasoning_content = ""  # For DeepSeek Thinking Mode
                    finish_reason = None

                    async for line in response.aiter_lines():
                        if not line.startswith("data: "):
                            continue
                        json_str = line[6:].strip()
                        if json_str == "[DONE]":
                            break
                        try:
                            chunk = json.loads(json_str)
                        except json.JSONDecodeError:
                            continue

                        choices = chunk.get("choices", [])
                        if not choices:
                            continue

                        delta = choices[0].get("delta", {})
                        finish_reason = choices[0].get("finish_reason")

                        # Handle reasoning content (DeepSeek Thinking Mode)
                        if delta.get("reasoning_content"):
                            reasoning_content += delta["reasoning_content"]

                        if delta.get("content"):
                            text = delta["content"]
                            text_content += text
                            yield f"data: {json.dumps({'type': 'content', 'content': text})}\n\n"

                        if delta.get("tool_calls"):
                            for tc in delta["tool_calls"]:
                                idx = tc.get("index", 0)
                                if idx not in tool_calls_in_progress:
                                    tool_calls_in_progress[idx] = {
                                        "id": tc.get("id", ""),
                                        "name": "",
                                        "arguments": "",
                                    }
                                if tc.get("id"):
                                    tool_calls_in_progress[idx]["id"] = tc["id"]
                                if tc.get("function", {}).get("name"):
                                    tool_calls_in_progress[idx]["name"] = tc["function"]["name"]
                                    yield f"data: {json.dumps({'type': 'tool_call', 'name': tc['function']['name'], 'query': ''})}\n\n"
                                if tc.get("function", {}).get("arguments"):
                                    tool_calls_in_progress[idx]["arguments"] += tc["function"]["arguments"]

                    # Process completed tool calls
                    if finish_reason == "tool_calls" or tool_calls_in_progress:
                        # Collect all tool call results first (critical for DeepSeek Reasoner)
                        batch_tool_calls = []

                        for idx, tc in tool_calls_in_progress.items():
                            try:
                                tool_args = json.loads(tc["arguments"]) if tc["arguments"] else {}
                            except json.JSONDecodeError:
                                tool_args = {}

                            yield f"data: {json.dumps({'type': 'tool_call_update', 'name': tc['name'], 'query': tool_args.get('query', '')})}\n\n"

                            result, event = await _execute_tool(
                                db, workspace_id, client, tc["name"], tool_args, session_id
                            )

                            if event:
                                yield f"data: {json.dumps(event)}\n\n"

                            yield f"data: {json.dumps({'type': 'tool_result', 'name': tc['name'], 'success': 'error' not in result.lower()})}\n\n"

                            batch_tool_calls.append({
                                "id": tc["id"],
                                "name": tc["name"],
                                "args": tool_args,
                                "result": result,
                            })

                        # Add all tool calls as ONE batch (critical for DeepSeek Reasoner)
                        if batch_tool_calls:
                            tool_result_messages = client.build_batch_tool_result_messages(
                                provider,
                                batch_tool_calls,
                                reasoning_content=reasoning_content if provider == "deepseek" else None,
                            )
                            messages.extend(tool_result_messages)
                            reasoning_content = ""  # Reset after use

                        if tool_calls_in_progress:
                            continue

                    if text_content or finish_reason == "stop":
                        yield "data: [DONE]\n\n"
                        return

    # Iteration limit reached - ask model for final response
    print(f"[CREATION-SPACE] Max iterations ({MAX_TOOL_ITERATIONS}) reached, requesting final response", flush=True)

    # Add system message informing about the limit
    messages.append({
        "role": "user",
        "content": (
            "СИСТЕМНОЕ УВЕДОМЛЕНИЕ: Ты достиг лимита в 25 итераций использования инструментов. "
            "Пожалуйста, дай финальный ответ пользователю на основе уже собранной информации. "
            "Если ты не смог выполнить задачу полностью, объясни что удалось сделать и что осталось."
        )
    })

    # Make one final call without tools to get text response
    final_payload = client.build_tools_payload(
        model_name=model_name,
        provider=provider,
        messages=messages,
        tools=None,  # No tools - force text response
        max_tokens=MAX_TOKENS,
        stream=True,
    )
    final_payload["temperature"] = 0

    # Stream final response
    timeout = httpx.Timeout(300.0)
    async with httpx.AsyncClient(timeout=timeout) as http_client:
        try:
            async with http_client.stream("POST", endpoint, json=final_payload, headers=headers) as response:
                if response.status_code >= 400:
                    yield f"data: {json.dumps({'type': 'content', 'content': 'Превышен лимит итераций. Попробуйте упростить запрос.'})}\n\n"
                    yield "data: [DONE]\n\n"
                    return
                
                async for line in response.aiter_lines():
                    if not line or not line.startswith("data: "):
                        continue
                    data = line[6:]
                    if data == "[DONE]":
                        break
                    try:
                        event = json.loads(data)
                        delta = event.get("choices", [{}])[0].get("delta", {})
                        content = delta.get("content", "")
                        if content:
                            yield f"data: {json.dumps({'type': 'content', 'content': content})}\n\n"
                    except:
                        continue
        except Exception as e:
            print(f"[CREATION-SPACE] Final response failed: {e}", flush=True)
            yield f"data: {json.dumps({'type': 'content', 'content': 'Превышен лимит итераций. Попробуйте упростить запрос.'})}\n\n"

    yield "data: [DONE]\n\n"


async def _stream_responses_api(
    db: AsyncSession,
    workspace_id: str,
    client: AIClient,
    endpoint: str,
    headers: dict,
    payload: dict,
    messages: list[dict],
    iteration: int,
    session_id: str | None = None,
) -> AsyncGenerator[str, None]:
    """Stream from OpenAI Responses API with tool calling support."""
    timeout = httpx.Timeout(300.0)
    
    async with httpx.AsyncClient(timeout=timeout) as http_client:
        async with http_client.stream("POST", endpoint, json=payload, headers=headers) as response:
            if response.status_code >= 400:
                error_body = await response.aread()
                error_text = error_body.decode("utf-8", errors="replace")
                print(f"[CREATION-SPACE] Responses API error {response.status_code}: {error_text}", flush=True)
                yield f"data: {json.dumps({'type': 'error', 'content': f'API error: {error_text[:500]}'})}\n\n"
                yield "__DONE__"
                return

            text_content = ""
            function_calls: dict[str, dict] = {}  # call_id -> {name, arguments}
            current_function_call_id = None
            response_completed = False

            async for line in response.aiter_lines():
                if not line.startswith("event:") and not line.startswith("data:"):
                    continue
                    
                if line.startswith("event:"):
                    event_type = line[6:].strip()
                    continue
                    
                if not line.startswith("data: "):
                    continue
                    
                json_str = line[6:].strip()
                if not json_str:
                    continue
                    
                try:
                    event_data = json.loads(json_str)
                except json.JSONDecodeError:
                    continue

                event_type = event_data.get("type", "")

                # Handle different Responses API streaming events
                if event_type == "response.output_text.delta":
                    delta_text = event_data.get("delta", "")
                    if delta_text:
                        text_content += delta_text
                        yield f"data: {json.dumps({'type': 'content', 'content': delta_text})}\n\n"

                elif event_type == "response.function_call_arguments.delta":
                    call_id = event_data.get("call_id", "")
                    delta_args = event_data.get("delta", "")
                    if call_id and call_id in function_calls:
                        function_calls[call_id]["arguments"] += delta_args

                elif event_type == "response.output_item.added":
                    item = event_data.get("item", {})
                    if item.get("type") == "function_call":
                        call_id = item.get("call_id", "")
                        func_name = item.get("name", "")
                        if call_id:
                            function_calls[call_id] = {
                                "name": func_name,
                                "arguments": "",
                            }
                            current_function_call_id = call_id
                            yield f"data: {json.dumps({'type': 'tool_call', 'name': func_name, 'query': ''})}\n\n"

                elif event_type == "response.output_item.done":
                    item = event_data.get("item", {})
                    if item.get("type") == "function_call":
                        call_id = item.get("call_id", "")
                        func_name = item.get("name", "")
                        arguments_str = item.get("arguments", "{}")
                        
                        # Store or update function call
                        if call_id:
                            function_calls[call_id] = {
                                "name": func_name,
                                "arguments": arguments_str,
                            }

                elif event_type == "response.completed":
                    response_completed = True
                    
                elif event_type == "response.done":
                    response_completed = True

            # After stream ends, process any function calls
            if function_calls:
                print(f"[CREATION-SPACE] Processing {len(function_calls)} function calls", flush=True)
                for call_id, fc in function_calls.items():
                    print(f"[CREATION-SPACE] Executing tool: {fc['name']}", flush=True)
                    try:
                        tool_args = json.loads(fc["arguments"]) if fc["arguments"] else {}
                    except json.JSONDecodeError:
                        tool_args = {}

                    yield f"data: {json.dumps({'type': 'tool_call_update', 'name': fc['name'], 'query': tool_args.get('query', '')})}\n\n"

                    result, event = await _execute_tool(
                        db, workspace_id, client, fc["name"], tool_args, session_id
                    )
                    
                    print(f"[CREATION-SPACE] Tool result length: {len(result)}", flush=True)

                    if event:
                        yield f"data: {json.dumps(event)}\n\n"

                    yield f"data: {json.dumps({'type': 'tool_result', 'name': fc['name'], 'success': 'error' not in result.lower()})}\n\n"

                    # Add to messages for next iteration (Responses API format)
                    tool_result_items = client.build_tool_result_messages(
                        "openai", call_id, fc["name"], tool_args, result,
                        use_responses_api=True
                    )
                    print(f"[CREATION-SPACE] Adding {len(tool_result_items)} items to messages", flush=True)
                    for item in tool_result_items:
                        print(f"[CREATION-SPACE]   Item keys: {list(item.keys())}", flush=True)
                    messages.extend(tool_result_items)

                print(f"[CREATION-SPACE] Messages after tool execution: {len(messages)}", flush=True)
                # Signal to continue iteration
                yield "__CONTINUE__"
                return

            # No function calls, just text content
            if text_content or response_completed:
                yield "__DONE__"
                return


@router.post("/creation-space-chat")
async def creation_space_chat(
    payload: CreationSpaceChatRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    if not payload.question.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Question is required",
        )

    user, workspace_id = await _resolve_workspace_id(db, request, payload.workspace_id)
    try:
        workspace_uuid = uuid.UUID(workspace_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid workspace ID",
        ) from exc

    client = AIClient(db)

    messages = [
        {"role": "system", "content": _build_system_prompt(payload.memory, payload.session_id)},
        *[
            {"role": item.role, "content": item.content}
            for item in (payload.chat_history or [])
        ],
        {"role": "user", "content": payload.question},
    ]

    return StreamingResponse(
        _stream_with_tools(db, workspace_uuid, client, messages, payload.memory, payload.session_id),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/creation-space-confirm-task")
async def confirm_task_creation(
    payload: ConfirmTaskRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Confirm and create a task after preview."""
    user, workspace_id = await _resolve_workspace_id(db, request, payload.workspace_id)

    confirmation = _pending_confirmations.get(payload.confirmation_id)
    if not confirmation:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Confirmation expired or not found",
        )

    if confirmation["workspace_id"] != workspace_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Workspace mismatch",
        )

    preview = confirmation["preview"]

    # Use user-provided priority/deadline or fallback to preview values
    final_priority = payload.priority if payload.priority is not None else preview.get("priority", 5)
    
    # Convert deadline string to datetime if needed, normalize empty strings to None
    deadline_str = payload.deadline if payload.deadline else preview.get("deadline")
    deadline = None
    if isinstance(deadline_str, str):
        deadline_str = deadline_str.strip() if deadline_str else None
        if deadline_str:
            try:
                from datetime import datetime
                # Handle ISO format with timezone
                deadline = datetime.fromisoformat(deadline_str.replace("Z", "+00:00"))
            except ValueError:
                deadline = None

    # Normalize assigned_to (empty string -> None)
    assigned_to = preview.get("assigned_to")
    if isinstance(assigned_to, str) and not assigned_to.strip():
        assigned_to = None
    else:
        assigned_to = assigned_to if assigned_to else None

    # Create the task
    task = await tasks_service.create_task(
        db,
        workspace_id=workspace_id,
        assigned_by=user.id,
        payload={
            "title": preview["title"],
            "description": preview["description"],
            "assigned_to": assigned_to,
            "priority": final_priority,
            "deadline": deadline,
        },
    )

    # Clean up confirmation
    del _pending_confirmations[payload.confirmation_id]

    # Send push notification
    try:
        await send_push_notification(
            db,
            user_id=preview["assigned_to"],
            title="Новая задача",
            body=preview["title"],
            url=f"/tasks/{task.id}",
        )
    except Exception as e:
        print(f"[CREATION-SPACE] Push notification error: {e}", flush=True)

    return {"status": "created", "task_id": str(task.id)}


# === File Upload Functions ===

def _parse_pdf(content: bytes) -> str:
    """Extract text from PDF file."""
    try:
        from pypdf import PdfReader
        reader = PdfReader(io.BytesIO(content))
        text_parts = []
        for page_num, page in enumerate(reader.pages[:50]):  # Max 50 pages
            text = page.extract_text() or ""
            if text.strip():
                text_parts.append(f"--- Страница {page_num + 1} ---\n{text}")
        return "\n\n".join(text_parts)
    except Exception as e:
        return f"[Ошибка чтения PDF: {str(e)}]"


def _parse_docx(content: bytes) -> str:
    """Extract text from Word document."""
    try:
        from docx import Document
        doc = Document(io.BytesIO(content))
        paragraphs = [p.text for p in doc.paragraphs if p.text.strip()]
        return "\n\n".join(paragraphs)
    except Exception as e:
        return f"[Ошибка чтения DOCX: {str(e)}]"


def _parse_xlsx(content: bytes) -> str:
    """Extract text from Excel file."""
    try:
        from openpyxl import load_workbook
        wb = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
        text_parts = []
        for sheet_name in list(wb.sheetnames)[:5]:  # Max 5 sheets
            sheet = wb[sheet_name]
            rows = []
            for row_num, row in enumerate(sheet.iter_rows(values_only=True)):
                if row_num >= 300:  # Max 300 rows per sheet
                    rows.append("... [остальные строки обрезаны]")
                    break
                row_text = " | ".join(str(cell) if cell is not None else "" for cell in row)
                if row_text.strip():
                    rows.append(row_text)
            if rows:
                text_parts.append(f"--- Лист: {sheet_name} ---\n" + "\n".join(rows))
        return "\n\n".join(text_parts)
    except Exception as e:
        return f"[Ошибка чтения Excel: {str(e)}]"


def _parse_text(content: bytes, filename: str) -> str:
    """Extract text from text files."""
    try:
        return content.decode("utf-8")
    except UnicodeDecodeError:
        try:
            return content.decode("cp1251")
        except UnicodeDecodeError:
            return f"[Ошибка декодирования текстового файла {filename}]"


def _cleanup_old_sessions():
    """Remove sessions older than SESSION_TTL_HOURS."""
    now = datetime.utcnow()
    cutoff = now - timedelta(hours=SESSION_TTL_HOURS)
    expired_sessions = [
        sid for sid, files in _uploaded_files.items()
        if files and all(
            datetime.fromisoformat(f.get("uploaded_at", "2000-01-01")) < cutoff
            for f in files.values()
        )
    ]
    for sid in expired_sessions:
        del _uploaded_files[sid]


@router.post("/creation-space-upload-files")
async def upload_files_for_chat(
    request: Request,
    files: list[UploadFile] = File(...),
    session_id: str = Form(None),
    db: AsyncSession = Depends(get_db),
) -> UploadFilesResponse:
    """Upload files for Creation Space chat context."""
    # Validate auth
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
    
    # Verify token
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
    
    # Cleanup old sessions periodically
    _cleanup_old_sessions()
    
    # Check file count
    if len(files) > MAX_FILES_PER_UPLOAD:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Maximum {MAX_FILES_PER_UPLOAD} files allowed per upload"
        )
    
    # Create or get session
    if not session_id:
        session_id = str(uuid.uuid4())
    
    if session_id not in _uploaded_files:
        _uploaded_files[session_id] = {}
    
    uploaded_files_info: list[UploadedFileInfo] = []
    
    for file in files:
        # Check file size
        content = await file.read()
        if len(content) > MAX_FILE_SIZE:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"File {file.filename} exceeds maximum size of 50MB"
            )
        
        # Determine file type and parse
        filename = file.filename or "unknown"
        ext = filename.lower().split(".")[-1] if "." in filename else ""
        
        if ext == "pdf":
            text_content = _parse_pdf(content)
        elif ext == "docx":
            text_content = _parse_docx(content)
        elif ext in ("xlsx", "xls"):
            text_content = _parse_xlsx(content)
        elif ext in ("txt", "md", "csv", "json", "xml", "html", "css", "js", "py", "ts", "tsx"):
            text_content = _parse_text(content, filename)
        else:
            text_content = f"[Неподдерживаемый формат файла: {ext}]"
        
        # Generate file ID
        file_id = f"file_{len(_uploaded_files[session_id]) + 1}"
        
        # Store file info
        _uploaded_files[session_id][file_id] = {
            "filename": filename,
            "content": text_content,
            "size": len(content),
            "uploaded_at": datetime.utcnow().isoformat(),
        }
        
        # Create preview
        preview = text_content[:500] if text_content else "[Нет содержимого]"
        
        uploaded_files_info.append(UploadedFileInfo(
            file_id=file_id,
            filename=filename,
            size=len(content),
            content_preview=preview,
        ))
    
    return UploadFilesResponse(
        files=uploaded_files_info,
        session_id=session_id,
    )
