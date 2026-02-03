from __future__ import annotations

import io
import json
import logging
import uuid
from datetime import datetime
from typing import Any

from telegram import Update, InlineKeyboardButton, InlineKeyboardMarkup, CallbackQuery
from telegram.helpers import escape_markdown
from telegram.ext import ContextTypes

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.db.models.telegram_user import TelegramUser
from app.db.models.profile import Profile
from app.db.models.task import Task
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.db.models.app_role import AppRole
from app.db.session import SessionLocal as async_session_maker
from app.services.ai_client import AIClient
from app.services import tasks as tasks_service

import httpx

ACTION_KEY = "creation_space"
MAX_TOKENS = 8000
MAX_TOOL_ITERATIONS = 30

_pending_confirmations: dict[str, dict[str, Any]] = {}
_uploaded_files: dict[int, list[dict[str, Any]]] = {}
_chat_history: dict[int, list[dict[str, str]]] = {}

logger = logging.getLogger(__name__)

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
        "description": "Получить список сотрудников с их должностями и количеством открытых задач",
        "parameters": {"type": "object", "properties": {}, "required": []},
    },
}

GET_EMPLOYEE_TASKS_TOOL = {
    "type": "function",
    "function": {
        "name": "get_employee_tasks",
        "description": "Получить задачи конкретного сотрудника",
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

ALL_TOOLS = [
    LIST_EMPLOYEES_TOOL,
    GET_EMPLOYEE_TASKS_TOOL,
    CREATE_TASK_TOOL,
    SEARCH_DOCUMENTATION_TOOL,
    WEB_SEARCH_TOOL,
]

SYSTEM_PROMPT = """Ты — AI-ассистент для создания задач в системе SwiftTask.

Твоя задача — помочь администратору:
1. Понять контекст задачи
2. Найти подходящего исполнителя
3. Сформулировать задачу

Инструменты:
- list_employees: Получить список сотрудников
- get_employee_tasks: Посмотреть задачи сотрудника
- search_documentation: Поиск по документации
- web_search: Поиск в интернете
- create_task: Создать задачу (требует подтверждения)

Когда используешь create_task, задача будет показана пользователю для подтверждения.

Отвечай на русском языке. Будь конкретен и полезен.
"""


async def _execute_list_employees(db: AsyncSession, workspace_id: uuid.UUID) -> str:
    result = await db.execute(
        select(
            WorkspaceMember.user_id,
            WorkspaceMember.role,
            Profile.full_name,
            Profile.job_title,
        )
        .outerjoin(Profile, Profile.user_id == WorkspaceMember.user_id)
        .where(
            WorkspaceMember.workspace_id == workspace_id,
            WorkspaceMember.role.in_([AppRole.USER]),
        )
    )
    rows = result.all()

    employees = []
    for user_id, role, full_name, title in rows:
        task_count = await db.scalar(
            select(func.count())
            .select_from(Task)
            .where(
                Task.assigned_to == user_id,
                Task.workspace_id == workspace_id,
                Task.status.in_(["pending", "in_progress"]),
            )
        )
        employees.append({
            "user_id": str(user_id),
            "name": full_name or "Без имени",
            "position": title or "Не указана",
            "open_tasks": task_count or 0,
        })

    if not employees:
        return "Сотрудники не найдены"

    return json.dumps(employees, ensure_ascii=False, indent=2)


async def _execute_get_employee_tasks(
    db: AsyncSession, workspace_id: uuid.UUID, user_id_str: str, status: str, limit: int
) -> str:
    try:
        user_uuid = uuid.UUID(user_id_str)
    except ValueError:
        return f"Некорректный UUID: {user_id_str}"

    query = select(Task).where(
        Task.assigned_to == user_uuid,
        Task.workspace_id == workspace_id,
    )
    if status != "all":
        query = query.where(Task.status == status)
    query = query.order_by(Task.created_at.desc()).limit(limit)

    result = await db.execute(query)
    tasks = result.scalars().all()

    if not tasks:
        return "Задачи не найдены"

    task_list = []
    for t in tasks:
        task_list.append({
            "id": str(t.id),
            "title": t.title,
            "status": t.status,
            "priority": t.priority,
            "created_at": t.created_at.isoformat() if t.created_at else None,
        })

    return json.dumps(task_list, ensure_ascii=False, indent=2)


async def _execute_search_documentation(
    db: AsyncSession, workspace_id: uuid.UUID, query: str, client: AIClient
) -> str:
    from app.api.v1.routers.edge_creation_space import _execute_search_documentation as search_docs
    return await search_docs(db, str(workspace_id), query, client)


async def _execute_web_search(query: str, workspace_id: uuid.UUID, db: AsyncSession) -> str:
    from app.api.v1.routers.edge_creation_space import _execute_web_search as web_search
    return await web_search(query, str(workspace_id), db)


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

    if tool_name == "search_documentation":
        result = await _execute_search_documentation(
            db, workspace_id, tool_args.get("query", ""), client
        )
        return result, None, None

    if tool_name == "web_search":
        result = await _execute_web_search(
            tool_args.get("query", ""), workspace_id, db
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
) -> None:
    telegram_id = tg_user.telegram_id
    workspace_id = tg_user.workspace_id

    if telegram_id not in _chat_history:
        _chat_history[telegram_id] = []

    _chat_history[telegram_id].append({"role": "user", "content": text})
    
    if len(_chat_history[telegram_id]) > 20:
        _chat_history[telegram_id] = _chat_history[telegram_id][-20:]

    await update.message.reply_text("🤔 Обрабатываю запрос...")

    async with async_session_maker() as db:
        client = AIClient(db)
        
        messages = [{"role": "system", "content": SYSTEM_PROMPT}]
        messages.extend(_chat_history[telegram_id])

        try:
            response_text, confirmation_id, preview = await _run_tool_loop(
                db, workspace_id, client, messages, telegram_id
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
                
                for i in range(0, len(response_text), 4000):
                    chunk = response_text[i:i+4000]
                    await update.message.reply_text(chunk)

        except Exception as e:
            logger.exception("Failed to process admin chat message")
            await update.message.reply_text(f"Произошла ошибка: {str(e)[:500]}")


async def _run_tool_loop(
    db: AsyncSession,
    workspace_id: uuid.UUID,
    client: AIClient,
    messages: list[dict],
    telegram_id: int,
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

                result, conf_id, prev = await _execute_tool(
                    tool_name, tool_args, db, workspace_id, client, telegram_id
                )
                if conf_id:
                    confirmation_id = conf_id
                    preview = prev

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

                    result, conf_id, prev = await _execute_tool(
                        tool_name, tool_args, db, workspace_id, client, telegram_id
                    )
                    if conf_id:
                        confirmation_id = conf_id
                        preview = prev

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

    _uploaded_files[telegram_id].append({
        "filename": document.file_name,
        "content": content[:8000],
        "size": len(file_bytes),
    })

    file_context = f"Загружен файл: {document.file_name}\n\nСодержимое:\n{content[:2000]}"
    
    if telegram_id not in _chat_history:
        _chat_history[telegram_id] = []
    
    _chat_history[telegram_id].append({"role": "user", "content": file_context})

    await update.message.reply_text(
        f"📎 Файл '{document.file_name}' загружен и добавлен в контекст.\n"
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
            new_task = await tasks_service.create_task(
                db=db,
                title=task_data["title"],
                description=task_data["description"],
                assigned_to=uuid.UUID(task_data["assigned_to"]),
                created_by=tg_user.user_id,
                workspace_id=uuid.UUID(task_data["workspace_id"]),
                priority=task_data["priority"],
                deadline=task_data.get("deadline"),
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
                task_data["description"],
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
