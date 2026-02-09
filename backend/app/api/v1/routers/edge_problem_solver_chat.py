from __future__ import annotations

import json
import uuid
from datetime import date, datetime
from typing import Any, AsyncGenerator

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

import httpx

from app.core.deps import get_db
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.task import Task
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.services.ai_client import AIClient
from app.services import tasks as tasks_service
from app.services.problem_reports import list_open_reports, resolve_problem_report
from app.schemas.edge_creation_space import MemoryItem
from app.api.v1.routers.edge_creation_space import (
    ALL_TOOLS as CREATION_SPACE_TOOLS,
    _execute_tool as execute_creation_tool,
)

router = APIRouter(prefix="/edge", tags=["edge-problem-solver-chat"])

ACTION_KEY = "problem_solver"
MAX_TOKENS = 8000
MAX_TOOL_ITERATIONS = 30

GET_TASK_TOOL = {
    "type": "function",
    "function": {
        "name": "get_task",
        "description": "Получить подробности задачи по ID",
        "parameters": {
            "type": "object",
            "properties": {
                "task_id": {
                    "type": "string",
                    "description": "UUID задачи",
                },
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
                "task_id": {
                    "type": "string",
                    "description": "UUID задачи",
                },
                "patch": {
                    "type": "object",
                    "properties": {
                        "title": {"type": "string"},
                        "description": {"type": "string"},
                        "assigned_to": {
                            "type": "string",
                            "description": "UUID сотрудника",
                        },
                        "status": {
                            "type": "string",
                            "enum": ["pending", "in_progress", "completed"],
                        },
                        "priority": {"type": "integer", "minimum": 0, "maximum": 10},
                        "deadline": {
                            "type": "string",
                            "description": "ISO дата дедлайна",
                        },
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
                "report_id": {
                    "type": "string",
                    "description": "UUID отчёта о проблеме",
                },
                "resolution_note": {
                    "type": "string",
                    "description": "Краткое описание принятого решения",
                },
            },
            "required": ["report_id"],
        },
    },
}

PROBLEM_SOLVER_EXTRA_TOOLS = [
    GET_TASK_TOOL,
    UPDATE_TASK_TOOL,
    RESOLVE_PROBLEM_REPORT_TOOL,
]

ALL_TOOLS = [
    *CREATION_SPACE_TOOLS,
    *PROBLEM_SOLVER_EXTRA_TOOLS,
]

SYSTEM_PROMPT = """Ты — Problem Solver для администраторов в системе SwiftTask.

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


class ChatMessage(BaseModel):
    role: str
    content: str


class ProblemSolverChatRequest(BaseModel):
    question: str
    chat_history: list[ChatMessage] = Field(default_factory=list)
    workspace_id: str | None = None
    memory: list[MemoryItem] | None = None
    session_id: str | None = None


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
        if not membership or membership.role.value != "admin":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Admin access required",
            )
    return user, str(resolved_workspace_id)


def _today_date_str() -> str:
    return date.today().isoformat()


def _format_reports(reports: list[dict[str, Any]]) -> str:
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


def _format_memory(memory: list[MemoryItem] | None) -> str:
    if not memory:
        return ""
    lines = ["\n\n=== ЗАМЕТКИ ИЗ ПАМЯТИ ==="]
    for item in memory[-20:]:
        lines.append(f"[{item.category}] {item.key}: {item.summary}")
        if item.related_files:
            lines.append(f"  Файлы: {', '.join(item.related_files)}")
        if item.related_employees:
            lines.append(f"  Сотрудники: {', '.join(item.related_employees)}")
    return "\n".join(lines)


async def _execute_get_task(db: AsyncSession, workspace_id: str, task_id: str) -> str:
    try:
        task_uuid = uuid.UUID(task_id)
    except ValueError:
        return "Ошибка: некорректный task_id"

    try:
        workspace_uuid = uuid.UUID(workspace_id)
    except ValueError:
        return "Ошибка: некорректный workspace_id"

    result = await db.execute(
        select(Task).where(Task.id == task_uuid, Task.workspace_id == workspace_uuid)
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
    workspace_id: str,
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
            workspace_id=workspace_id,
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


async def _execute_resolve_report(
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


async def _execute_tool(
    tool_name: str,
    tool_args: dict,
    db: AsyncSession,
    workspace_id: str,
    user_id: uuid.UUID,
    client: AIClient,
    session_id: str | None = None,
) -> tuple[str, dict | None]:
    if tool_name == "get_task":
        result = await _execute_get_task(
            db, workspace_id, tool_args.get("task_id", "")
        )
        return result, None

    if tool_name == "update_task":
        result = await _execute_update_task(
            db,
            workspace_id,
            user_id,
            tool_args.get("task_id", ""),
            tool_args.get("patch", {}),
        )
        return result, None

    if tool_name == "resolve_problem_report":
        result = await _execute_resolve_report(
            db,
            tool_args.get("report_id", ""),
            user_id,
            tool_args.get("resolution_note"),
        )
        return result, None

    return await execute_creation_tool(
        db,
        workspace_id,
        client,
        tool_name,
        tool_args,
        session_id,
    )


async def _stream_with_tools(
    db: AsyncSession,
    workspace_uuid: uuid.UUID,
    client: AIClient,
    initial_messages: list[dict],
    user_id: uuid.UUID,
    session_id: str | None = None,
) -> AsyncGenerator[str, None]:
    model_name, provider, endpoint, headers = await client.get_provider_config(
        ACTION_KEY, workspace_uuid
    )

    messages = initial_messages.copy()
    workspace_id = str(workspace_uuid)
    use_responses_api = client.is_responses_api_model(model_name)

    for iteration in range(MAX_TOOL_ITERATIONS):
        payload = client.build_tools_payload(
            model_name=model_name,
            provider=provider,
            messages=messages,
            tools=ALL_TOOLS,
            max_tokens=MAX_TOKENS,
            stream=True,
        )
        payload["temperature"] = 0

        if provider == "google":
            payload.pop("stream", None)
            timeout = httpx.Timeout(300.0)
            async with httpx.AsyncClient(timeout=timeout) as http_client:
                response = await http_client.post(endpoint, json=payload, headers=headers)
                if response.status_code >= 400:
                    error_text = response.text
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

                yield f"data: {json.dumps({'type': 'tool_call', 'name': tool_name, 'query': ''})}\n\n"

                result, event = await _execute_tool(
                    tool_name,
                    tool_args,
                    db,
                    workspace_id,
                    user_id,
                    client,
                    session_id,
                )
                if event:
                    yield f"data: {json.dumps(event)}\n\n"
                success = "error" not in (result or "").lower()
                yield f"data: {json.dumps({'type': 'tool_result', 'name': tool_name, 'success': success})}\n\n"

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
                if text_content:
                    yield f"data: {json.dumps({'type': 'content', 'content': text_content})}\n\n"
                return

        else:
            timeout = httpx.Timeout(300.0)
            async with httpx.AsyncClient(timeout=timeout) as http_client:
                async with http_client.stream("POST", endpoint, json=payload, headers=headers) as response:
                    if response.status_code >= 400:
                        error_text = await response.aread()
                        yield f"data: {json.dumps({'type': 'error', 'content': f'API error: {error_text.decode()[:500]}'})}\n\n"
                        return

                    tool_calls_data: list[dict] = []
                    reasoning_content = "" if provider == "deepseek" else None

                    async for line in response.aiter_lines():
                        if not line.startswith("data: "):
                            continue
                        data_str = line[6:]
                        if data_str == "[DONE]":
                            break

                        try:
                            chunk = json.loads(data_str)
                        except json.JSONDecodeError:
                            continue

                        if use_responses_api:
                            event_type = chunk.get("type", "")
                            if event_type == "response.output_text.delta":
                                delta_text = chunk.get("delta", "")
                                if delta_text:
                                    yield f"data: {json.dumps({'type': 'content', 'content': delta_text})}\n\n"
                            elif event_type == "response.function_call_arguments.done":
                                tool_name = chunk.get("name", "")
                                args_str = chunk.get("arguments", "{}")
                                call_id = chunk.get("call_id", "")
                                try:
                                    tool_args = json.loads(args_str)
                                except json.JSONDecodeError:
                                    tool_args = {}
                                tool_calls_data.append({
                                    "id": call_id,
                                    "name": tool_name,
                                    "arguments": tool_args,
                                })
                                yield f"data: {json.dumps({'type': 'tool_call', 'name': tool_name, 'query': ''})}\n\n"
                        else:
                            delta = chunk.get("choices", [{}])[0].get("delta", {})
                            if "content" in delta and delta["content"]:
                                yield f"data: {json.dumps({'type': 'content', 'content': delta['content']})}\n\n"

                            if provider == "deepseek" and isinstance(delta.get("reasoning_content"), str):
                                reasoning_content += delta["reasoning_content"]

                            if "tool_calls" in delta:
                                for tc in delta["tool_calls"]:
                                    idx = tc.get("index", 0)
                                    while len(tool_calls_data) <= idx:
                                        tool_calls_data.append({"id": "", "name": "", "arguments": ""})
                                    if "id" in tc:
                                        tool_calls_data[idx]["id"] = tc["id"]
                                    if "function" in tc:
                                        if "name" in tc["function"]:
                                            tool_calls_data[idx]["name"] = tc["function"]["name"]
                                            yield f"data: {json.dumps({'type': 'tool_call', 'name': tc['function']['name'], 'query': ''})}\n\n"
                                        if "arguments" in tc["function"]:
                                            tool_calls_data[idx]["arguments"] += tc["function"]["arguments"]

                    if tool_calls_data:
                        tool_results: list[dict] = []
                        for tc_data in tool_calls_data:
                            tool_name = tc_data.get("name", "")
                            args_raw = tc_data.get("arguments", {})
                            if isinstance(args_raw, str):
                                try:
                                    tool_args = json.loads(args_raw)
                                except json.JSONDecodeError:
                                    tool_args = {}
                            else:
                                tool_args = args_raw

                            if tool_name:
                                result, event = await _execute_tool(
                                    tool_name,
                                    tool_args,
                                    db,
                                    workspace_id,
                                    user_id,
                                    client,
                                    session_id,
                                )
                                if event:
                                    yield f"data: {json.dumps(event)}\n\n"
                                success = "error" not in (result or "").lower()
                                yield f"data: {json.dumps({'type': 'tool_result', 'name': tool_name, 'success': success})}\n\n"
                                tool_results.append({
                                    "id": tc_data.get("id", ""),
                                    "name": tool_name,
                                    "args": tool_args,
                                    "result": result,
                                })
                        if tool_results:
                            messages.extend(
                                client.build_batch_tool_result_messages(
                                    provider=provider,
                                    tool_calls=tool_results,
                                    reasoning_content=reasoning_content if provider == "deepseek" else None,
                                    use_responses_api=use_responses_api,
                                )
                            )
                        continue
                    else:
                        return

    yield f"data: {json.dumps({'type': 'error', 'content': 'Too many tool iterations'})}\n\n"


@router.post("/problem-solver-chat")
async def problem_solver_chat(
    payload: ProblemSolverChatRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    user, workspace_id = await _resolve_workspace_id(db, request, payload.workspace_id)
    workspace_uuid = uuid.UUID(workspace_id)

    reports = await list_open_reports(
        db=db,
        workspace_id=workspace_id,
        admin_id=user.id,
    )

    if not reports:
        async def empty_stream() -> AsyncGenerator[str, None]:
            yield f"data: {json.dumps({'type': 'content', 'content': 'Открытых проблем нет. Переключайтесь в Creation Space.'})}\n\n"
            yield "data: [DONE]\n\n"

        return StreamingResponse(
            empty_stream(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    reports_context = _format_reports(reports)
    memory_section = _format_memory(payload.memory)
    system_prompt = (
        f"{SYSTEM_PROMPT}\nСегодняшняя дата: {_today_date_str()}."
        f"{memory_section}\n\n{reports_context}"
    )

    messages: list[dict] = [{"role": "system", "content": system_prompt}]
    for msg in payload.chat_history:
        messages.append({"role": msg.role, "content": msg.content})
    messages.append({"role": "user", "content": payload.question})

    client = AIClient(db)

    async def event_stream() -> AsyncGenerator[str, None]:
        async for chunk in _stream_with_tools(
            db,
            workspace_uuid,
            client,
            messages,
            user.id,
            payload.session_id,
        ):
            yield chunk

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
