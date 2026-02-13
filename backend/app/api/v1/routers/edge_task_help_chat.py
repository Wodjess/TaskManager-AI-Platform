from __future__ import annotations

import json
import uuid
from typing import AsyncGenerator

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import text, select
from sqlalchemy.ext.asyncio import AsyncSession

import httpx

from app.core.config import settings
from app.core.deps import get_db
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.task import Task
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.services.ai_client import AIClient
from app.services.problem_reports import create_problem_report, resolve_admin_for_report

router = APIRouter(prefix="/edge", tags=["edge-task-help-chat"])

ACTION_KEY = "task_help_chat"
MAX_TOKENS = 8000
MAX_TOOL_ITERATIONS = 20

SEARCH_DOCUMENTATION_TOOL = {
    "type": "function",
    "function": {
        "name": "search_documentation",
        "description": "Семантический поиск по всей документации проекта. Возвращает релевантные фрагменты документации по запросу.",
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

WEB_SEARCH_TOOL = {
    "type": "function",
    "function": {
        "name": "web_search",
        "description": "Поиск актуальной информации в интернете. Используй для поиска технической документации, примеров кода, best practices.",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Поисковый запрос"}
            },
            "required": ["query"],
        },
    },
}

REPORT_PROBLEM_TOOL = {
    "type": "function",
    "function": {
        "name": "report_problem",
        "description": "Отправить администратору отчет о проблеме по задаче (срыв сроков, блокер, нехватка ресурсов). Используй, когда исполнитель сообщает о проблеме.",
        "parameters": {
            "type": "object",
            "properties": {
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
            "required": ["summary"],
        },
    },
}

ALL_TOOLS = [
    SEARCH_DOCUMENTATION_TOOL,
    WEB_SEARCH_TOOL,
    REPORT_PROBLEM_TOOL,
]

SYSTEM_PROMPT = """Ты — помощник по выполнению задач в системе управления проектами SwiftTask.

У тебя есть доступ к следующим инструментам:
- search_documentation: Поиск по документации проекта
- web_search: Поиск в интернете (технические вопросы, примеры кода, best practices)
- report_problem: Отправить администратору отчет о проблеме по задаче

Когда пользователь задает вопрос:
1. Сначала определи, нужно ли искать информацию
2. Если вопрос касается проекта — используй search_documentation
3. Если вопрос технический/общий — используй web_search
4. Дай развернутый полезный ответ на основе найденной информации

Если исполнитель сообщает о проблеме (риск срыва срока, блокер, отсутствуют ресурсы),
собери краткие детали и вызови report_problem. Если пользователь просит конкретного администратора,
укажи его имя/username в параметре admin_name. После этого сообщи, что отчет отправлен,
и укажи имя администратора, если оно доступно.

Отвечай на русском языке. Будь конкретен и полезен.
"""


class ChatMessage(BaseModel):
    role: str
    content: str


class TaskHelpChatRequest(BaseModel):
    task_id: str = Field(..., description="ID задачи")
    task_title: str = Field(..., description="Название задачи")
    task_description: str | None = Field(None, description="Описание задачи")
    question: str = Field(..., description="Вопрос пользователя")
    chat_history: list[ChatMessage] = Field(default_factory=list)
    workspace_id: str | None = None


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
                detail="Not a member of this workspace",
            )
    return user, str(resolved_workspace_id)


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


async def _execute_web_search(query: str, workspace_id: str, db: AsyncSession) -> str:
    """Web search using OpenAI Chat Completions API with web_search_options."""
    from app.db.models.workspace_secret import WorkspaceSecret
    from sqlalchemy import select
    import os
    
    result = await db.execute(
        select(WorkspaceSecret).where(
            WorkspaceSecret.workspace_id == workspace_id,
            WorkspaceSecret.secret_key == "OPENAI_KEY",
        )
    )
    secret = result.scalars().first()
    api_key = secret.secret_value if secret else None
    
    if not api_key:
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


async def _execute_report_problem(
    db: AsyncSession,
    workspace_id: str,
    user_id: uuid.UUID,
    task_id: str,
    summary: str,
    details: str | None,
    admin_name: str | None,
    tool_payload: dict | None = None,
) -> str:
    if not summary or not summary.strip():
        return "Ошибка: summary обязателен для отчета."

    try:
        task_uuid = uuid.UUID(task_id)
    except ValueError:
        return "Ошибка: некорректный task_id."

    try:
        workspace_uuid = uuid.UUID(workspace_id)
    except ValueError:
        return "Ошибка: некорректный workspace_id."

    result = await db.execute(
        select(Task).where(Task.id == task_uuid, Task.workspace_id == workspace_uuid)
    )
    task = result.scalars().first()
    if not task:
        return "Ошибка: задача не найдена."

    if task.assigned_to != user_id:
        return "Ошибка: отчет можно отправить только по своей задаче."

    assigned_admin_id = None
    if admin_name and admin_name.strip():
        resolved_admin_id, error_message, options = await resolve_admin_for_report(
            db, workspace_uuid, admin_name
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
            workspace_id=workspace_id,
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
    workspace_id: str,
    client: AIClient,
    user_id: uuid.UUID,
    task_id: str,
) -> str:
    """Execute a tool and return the result."""
    if tool_name == "search_documentation":
        return await _execute_search_documentation(
            db, workspace_id, tool_args.get("query", ""), client
        )

    if tool_name == "web_search":
        return await _execute_web_search(tool_args.get("query", ""), workspace_id, db)

    if tool_name == "report_problem":
        return await _execute_report_problem(
            db=db,
            workspace_id=workspace_id,
            user_id=user_id,
            task_id=task_id,
            summary=tool_args.get("summary", ""),
            details=tool_args.get("details"),
            admin_name=tool_args.get("admin_name"),
            tool_payload={
                "proposed_solution": tool_args.get("proposed_solution"),
            },
        )

    return f"Unknown tool: {tool_name}"


async def _stream_with_tools(
    db: AsyncSession,
    workspace_uuid: uuid.UUID,
    client: AIClient,
    initial_messages: list[dict],
    user_id: uuid.UUID,
    task_id: str,
) -> AsyncGenerator[str, None]:
    """Stream chat with tool calling support."""
    model_name, provider, endpoint, headers = await client.get_provider_config(
        ACTION_KEY, workspace_uuid
    )

    messages = initial_messages.copy()
    workspace_id = str(workspace_uuid)
    use_responses_api = client.is_responses_api_model(model_name)

    print(f"[TASK-HELP-CHAT] Starting tool loop, model={model_name}, provider={provider}", flush=True)

    for iteration in range(MAX_TOOL_ITERATIONS):
        print(f"[TASK-HELP-CHAT] Iteration {iteration + 1}/{MAX_TOOL_ITERATIONS}", flush=True)
        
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
                    print(f"[TASK-HELP-CHAT] Google API error {response.status_code}: {error_text}", flush=True)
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

                result = await _execute_tool(
                    tool_name,
                    tool_args,
                    db,
                    workspace_id,
                    client,
                    user_id,
                    task_id,
                )
                yield f"data: {json.dumps({'type': 'tool_result', 'name': tool_name, 'success': True})}\n\n"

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
            # OpenAI or OpenRouter
            timeout = httpx.Timeout(300.0)
            async with httpx.AsyncClient(timeout=timeout) as http_client:
                async with http_client.stream("POST", endpoint, json=payload, headers=headers) as response:
                    if response.status_code >= 400:
                        error_text = await response.aread()
                        print(f"[TASK-HELP-CHAT] API error {response.status_code}: {error_text.decode()}", flush=True)
                        yield f"data: {json.dumps({'type': 'error', 'content': f'API error: {error_text.decode()[:500]}'})}\n\n"
                        return

                    full_content = ""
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
                            # Handle Responses API format
                            event_type = chunk.get("type", "")
                            
                            if event_type == "response.output_text.delta":
                                delta_text = chunk.get("delta", "")
                                if delta_text:
                                    full_content += delta_text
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
                                yield f"data: {json.dumps({'type': 'tool_call', 'name': tool_name, 'query': tool_args.get('query', '')})}\n\n"
                        else:
                            # Standard Chat Completions API format
                            delta = chunk.get("choices", [{}])[0].get("delta", {})
                            
                            if "content" in delta and delta["content"]:
                                text = delta["content"]
                                full_content += text
                                yield f"data: {json.dumps({'type': 'content', 'content': text})}\n\n"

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

                    # Process tool calls if any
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
                                result = await _execute_tool(
                                    tool_name,
                                    tool_args,
                                    db,
                                    workspace_id,
                                    client,
                                    user_id,
                                    task_id,
                                )
                                yield f"data: {json.dumps({'type': 'tool_result', 'name': tool_name, 'success': True})}\n\n"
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


@router.post("/task-help-chat")
async def task_help_chat(
    payload: TaskHelpChatRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Chat endpoint for helping users with tasks. Supports streaming with SSE."""
    user, workspace_id = await _resolve_workspace_id(db, request, payload.workspace_id)
    workspace_uuid = uuid.UUID(workspace_id)

    task_context = f"Задача: {payload.task_title}"
    if payload.task_description:
        task_context += f"\n\nОписание задачи:\n{payload.task_description}"

    messages: list[dict] = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": f"Контекст задачи:\n{task_context}"},
        {"role": "assistant", "content": "Понял контекст задачи. Чем могу помочь?"},
    ]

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
            payload.task_id,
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
