from __future__ import annotations

import asyncio
import json
import logging
import uuid
from datetime import date
from typing import Any

from telegram import Update
from telegram.ext import ContextTypes

from sqlalchemy import select, func
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.telegram_user import TelegramUser
from app.db.models.task import Task
from app.db.session import SessionLocal as async_session_maker
from app.services.ai_client import AIClient
from app.services.problem_reports import create_problem_report, resolve_admin_for_report
from app.telegram.progress import ToolUsageEntry, edit_progress_message, typing_loop
from app.telegram.markdown import markdown_to_telegram_html, split_markdown_chunks

import httpx

ACTION_KEY = "task_help_chat"
MAX_TOKENS = 6196
MAX_TOOL_ITERATIONS = 20
MAX_CONTEXT_CHARS = 10_000

_chat_history: dict[int, list[dict[str, str]]] = {}

logger = logging.getLogger(__name__)

TOOL_LABELS = {
    "search_my_tasks": "Поиск моих задач",
    "search_documentation": "Поиск по документации",
    "web_search": "Поиск в интернете",
    "report_problem": "Отчет администратору",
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

SEARCH_MY_TASKS_TOOL = {
    "type": "function",
    "function": {
        "name": "search_my_tasks",
        "description": "Поиск по задачам текущего пользователя. Находит задачи по ключевым словам в названии и описании.",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Поисковый запрос"},
                "status": {
                    "type": "string",
                    "enum": ["pending", "in_progress", "completed", "all"],
                    "default": "all",
                    "description": "Фильтр по статусу задачи",
                },
            },
            "required": ["query"],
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
        "description": "Поиск актуальной информации в интернете. Используй для технических вопросов, примеров кода, best practices.",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Поисковый запрос"},
            },
            "required": ["query"],
        },
    },
}

REPORT_PROBLEM_TOOL = {
    "type": "function",
    "function": {
        "name": "report_problem",
        "description": "Отправить администратору отчет о проблеме по задаче (срыв сроков, блокер, нехватка ресурсов).",
        "parameters": {
            "type": "object",
            "properties": {
                "task_id": {
                    "type": "string",
                    "description": "UUID задачи, по которой есть проблема",
                },
                "summary": {
                    "type": "string",
                    "description": "Краткая суть проблемы (1-2 предложения)",
                },
                "details": {
                    "type": "string",
                    "description": "Детали: что случилось, влияние, ожидания, просьба",
                },
                "admin_name": {
                    "type": "string",
                    "description": "Имя или username администратора, если пользователь просит отправить отчет конкретному человеку",
                },
                "proposed_solution": {
                    "type": "string",
                    "description": "Опционально: предложенное решение или варианты",
                },
            },
            "required": ["task_id", "summary"],
        },
    },
}

ALL_TOOLS = [
    SEARCH_MY_TASKS_TOOL,
    SEARCH_DOCUMENTATION_TOOL,
    WEB_SEARCH_TOOL,
    REPORT_PROBLEM_TOOL,
]

SYSTEM_PROMPT = """Ты — AI-помощник для исполнителя задач в системе SwiftTask.

Твоя задача — помочь пользователю:
1. Найти информацию для выполнения задач
2. Ответить на технические вопросы
3. Найти релевантные задачи в истории

Инструменты:
- search_my_tasks: Поиск по задачам ТОЛЬКО этого пользователя
- search_documentation: Поиск по документации проекта
- web_search: Поиск в интернете
- report_problem: Отправить администратору отчет о проблеме по задаче

ВАЖНО: При использовании search_my_tasks ты видишь ТОЛЬКО задачи текущего пользователя!

Если исполнитель сообщает о проблеме по задаче, собери краткие детали, уточни task_id
и вызови report_problem. Если пользователь просит конкретного администратора, укажи его имя/username
в параметре admin_name. После этого сообщи, что отчет отправлен и укажи имя администратора,
если оно доступно.

Отвечай на русском языке. Будь конкретен и полезен. Не придумывай ответы, если не знаешь — лучше скажи, что не знаешь.
"""


def _today_date_str() -> str:
    return date.today().isoformat()


def _build_system_prompt() -> str:
    return f"{SYSTEM_PROMPT}\nСегодняшняя дата: {_today_date_str()}."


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


async def _execute_search_my_tasks(
    db: AsyncSession,
    user_id: uuid.UUID,
    workspace_id: uuid.UUID,
    query: str,
    status: str,
) -> str:
    base_query = select(Task).where(
        Task.assigned_to == user_id,
        Task.workspace_id == workspace_id,
    )
    
    if status != "all":
        base_query = base_query.where(Task.status == status)
    
    base_query = base_query.order_by(Task.created_at.desc()).limit(20)
    
    result = await db.execute(base_query)
    tasks = result.scalars().all()
    
    if not tasks:
        return "Задачи не найдены"
    
    query_lower = query.lower()
    matching_tasks = []
    
    for t in tasks:
        title_match = query_lower in (t.title or "").lower()
        desc_match = query_lower in (t.description or "").lower()
        
        if title_match or desc_match or not query:
            description = t.description or ""
            matching_tasks.append({
                "id": str(t.id),
                "title": t.title,
                "status": t.status,
                "priority": t.priority,
                "description": description,
                "created_at": t.created_at.isoformat() if t.created_at else None,
            })
    
    if not matching_tasks:
        return f"Задачи по запросу '{query}' не найдены"
    
    return json.dumps(matching_tasks[:10], ensure_ascii=False, indent=2)


async def _execute_search_documentation(
    db: AsyncSession, workspace_id: uuid.UUID, query: str, client: AIClient
) -> str:
    from app.api.v1.routers.edge_creation_space import _execute_search_documentation as search_docs
    return await search_docs(db, str(workspace_id), query, client)


async def _execute_web_search(query: str, workspace_id: uuid.UUID, db: AsyncSession) -> str:
    from app.api.v1.routers.edge_creation_space import _execute_web_search as web_search
    return await web_search(query, str(workspace_id), db)


async def _execute_report_problem(
    db: AsyncSession,
    workspace_id: uuid.UUID,
    user_id: uuid.UUID,
    task_id: str,
    summary: str,
    details: str | None,
    admin_name: str | None,
    tool_payload: dict | None = None,
) -> str:
    if not task_id:
        return "Ошибка: необходимо указать task_id."
    if not summary or not summary.strip():
        return "Ошибка: summary обязателен для отчета."

    try:
        task_uuid = uuid.UUID(task_id)
    except ValueError:
        return "Ошибка: некорректный task_id."

    result = await db.execute(
        select(Task).where(Task.id == task_uuid, Task.workspace_id == workspace_id)
    )
    task = result.scalars().first()
    if not task:
        return "Ошибка: задача не найдена."

    if task.assigned_to != user_id:
        return "Ошибка: отчет можно отправить только по своей задаче."

    assigned_admin_id = None
    if admin_name and admin_name.strip():
        resolved_admin_id, error_message, options = await resolve_admin_for_report(
            db, workspace_id, admin_name
        )
        if error_message:
            if options:
                options_text = ", ".join(options)
                return (
                    f"Ошибка: {error_message} "
                    f"Доступные администраторы: {options_text}."
                )
            return f"Ошибка: {error_message}"
        assigned_admin_id = resolved_admin_id

    payload = {
        "summary": summary,
        "details": details,
    }
    if tool_payload:
        payload["tool_payload"] = tool_payload
    if admin_name and admin_name.strip():
        payload["requested_admin"] = admin_name.strip()

    try:
        report, admin_name = await create_problem_report(
            db=db,
            workspace_id=str(workspace_id),
            task=task,
            reporter_id=user_id,
            summary=summary,
            details=details,
            assigned_admin_id=assigned_admin_id,
            payload=payload,
        )
    except Exception as exc:
        return f"Ошибка: не удалось отправить отчет ({str(exc)[:200]})"

    admin_label = admin_name or "администратору"
    return (
        f"Отчет отправлен {admin_label}. "
        "Администратор получил уведомление и скоро вернется с решением."
    )


async def _execute_tool(
    tool_name: str,
    tool_args: dict,
    db: AsyncSession,
    user_id: uuid.UUID,
    workspace_id: uuid.UUID,
    client: AIClient,
) -> str:
    if tool_name == "search_my_tasks":
        return await _execute_search_my_tasks(
            db, user_id, workspace_id,
            tool_args.get("query", ""),
            tool_args.get("status", "all"),
        )

    if tool_name == "search_documentation":
        return await _execute_search_documentation(
            db, workspace_id, tool_args.get("query", ""), client
        )

    if tool_name == "web_search":
        return await _execute_web_search(
            tool_args.get("query", ""), workspace_id, db
        )

    if tool_name == "report_problem":
        return await _execute_report_problem(
            db=db,
            workspace_id=workspace_id,
            user_id=user_id,
            task_id=tool_args.get("task_id", ""),
            summary=tool_args.get("summary", ""),
            details=tool_args.get("details"),
            admin_name=tool_args.get("admin_name"),
            tool_payload={
                "proposed_solution": tool_args.get("proposed_solution"),
            },
        )

    return f"Unknown tool: {tool_name}"


async def process_user_message(
    update: Update,
    context: ContextTypes.DEFAULT_TYPE,
    tg_user: TelegramUser,
    text: str,
    status_message=None,
) -> None:
    telegram_id = tg_user.telegram_id
    user_id = tg_user.user_id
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
        
        messages = [{"role": "system", "content": _build_system_prompt()}]
        messages.extend(_chat_history[telegram_id])

        try:
            response_text = await _run_tool_loop(
                db,
                user_id,
                workspace_id,
                client,
                messages,
                status_message,
                tool_usage,
            )

            if response_text:
                _chat_history[telegram_id].append({"role": "assistant", "content": response_text})
                _trim_chat_history(_chat_history[telegram_id])
                
                chunks = split_markdown_chunks(response_text)
                for chunk in chunks:
                    rendered = markdown_to_telegram_html(chunk)
                    await update.message.reply_text(rendered, parse_mode="HTML")

        except Exception as e:
            logger.exception("Failed to process user chat message")
            await update.message.reply_text(f"Произошла ошибка: {str(e)[:500]}")
        finally:
            stop_event.set()
            await typing_task


async def _run_tool_loop(
    db: AsyncSession,
    user_id: uuid.UUID,
    workspace_id: uuid.UUID,
    client: AIClient,
    messages: list[dict],
    status_message,
    tool_usage: list[ToolUsageEntry],
) -> str:
    model_name, provider, endpoint, headers = await client.get_provider_config(
        ACTION_KEY, workspace_id
    )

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
                return f"API error: {response.text[:500]}"
            data = response.json()

        if provider == "google":
            candidates = data.get("candidates", [])
            if not candidates:
                return "Нет ответа от AI"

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
                    result = await _execute_tool(
                        tool_name, tool_args, db, user_id, workspace_id, client
                    )
                    ok = _is_tool_success(result)
                except Exception as exc:
                    result = f"Ошибка инструмента {tool_name}: {str(exc)[:200]}"
                    ok = False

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
                return text_content

        else:
            choices = data.get("choices", [])
            if not choices:
                return "Нет ответа от AI"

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
                        result = await _execute_tool(
                            tool_name, tool_args, db, user_id, workspace_id, client
                        )
                        ok = _is_tool_success(result)
                    except Exception as exc:
                        result = f"Ошибка инструмента {tool_name}: {str(exc)[:200]}"
                        ok = False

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
                return content

    return "Достигнут лимит итераций"


def _is_tool_success(result: str) -> bool:
    lowered = (result or "").lower()
    if lowered.startswith("ошибка") or lowered.startswith("unknown tool") or lowered.startswith("api error"):
        return False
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
