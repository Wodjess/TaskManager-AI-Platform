from __future__ import annotations

import json
import uuid
from typing import AsyncGenerator

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import StreamingResponse
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

import httpx

from app.core.config import settings
from app.core.deps import get_db
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.edge_documentation_chat import EdgeDocumentationChatRequest
from app.services.ai_client import AIClient

router = APIRouter(prefix="/edge", tags=["edge-documentation"])

ACTION_KEY = "documentation_chat"
MAX_TOKENS = settings.documentation_chat_max_tokens
MAX_TOOL_ITERATIONS = 25
SEMANTIC_MATCH_LIMIT = 20

SEARCH_TOOL = {
    "type": "function",
    "function": {
        "name": "search_documentation",
        "description": "Поиск релевантной информации в базе документации проекта. Используй этот инструмент когда нужно найти техническую информацию, примеры кода, описание API или конфигурации.",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": "Поисковый запрос для семантического поиска по документации"
                }
            },
            "required": ["query"]
        }
    }
}


def _build_system_prompt() -> str:
    return (
        "Ты - ассистент для поиска информации в документации проектов. "
        "У тебя есть доступ к инструменту search_documentation для поиска информации с помощью семантического движка.\n\n"
        "ИНСТРУКЦИИ:\n"
        "- Используй search_documentation когда нужно найти техническую информацию\n"
        "- Можешь вызывать поиск несколько раз с разными запросами если нужно\n"
        "- Отвечай на русском языке\n"
        "- Указывай источники (названия файлов) в ответе\n"
        "- Если поиск не дал результатов, честно об этом скажи\n"
        "- Не выдумывай и не предполагай в ответе\n"
        "- Если в документации есть примеры кода или конфигураций, приводи их в ответе"
    )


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


def _embedding_to_vector_literal(embedding: list[float]) -> str:
    return "[" + ", ".join(str(value) for value in embedding) + "]"


async def _execute_search_tool(
    db: AsyncSession,
    workspace_uuid: uuid.UUID,
    client: AIClient,
    query: str,
) -> str:
    """Execute search_documentation tool and return formatted results."""
    embedding = await client.embed_text(
        action_key=ACTION_KEY,
        workspace_id=workspace_uuid,
        input_text=query,
    )
    embedding_literal = _embedding_to_vector_literal(embedding)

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
            "match_count": SEMANTIC_MATCH_LIMIT,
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


async def _stream_with_tools(
    db: AsyncSession,
    workspace_uuid: uuid.UUID,
    client: AIClient,
    initial_messages: list[dict],
) -> AsyncGenerator[str, None]:
    """
    Stream chat with tool calling support.
    Yields SSE events for tool calls and text content.
    """
    model_name, provider, endpoint, headers = await client.get_provider_config(
        ACTION_KEY, workspace_uuid
    )

    messages = initial_messages.copy()
    tool_call_count = 0

    for iteration in range(MAX_TOOL_ITERATIONS):
        payload = client.build_tools_payload(
            model_name=model_name,
            provider=provider,
            messages=messages,
            tools=[SEARCH_TOOL],
            max_tokens=MAX_TOKENS,
            stream=True,
        )

        if provider == "google":
            # Google doesn't support streaming with tools well, use non-streaming
            payload.pop("stream", None)
            timeout = httpx.Timeout(300.0)
            async with httpx.AsyncClient(timeout=timeout) as http_client:
                response = await http_client.post(endpoint, json=payload, headers=headers)
                if response.status_code >= 400:
                    error_text = response.text
                    print(f"[DOC-CHAT] Google API error {response.status_code}: {error_text}", flush=True)
                    yield f"data: {json.dumps({'type': 'error', 'content': f'API error: {error_text[:500]}'})}\n\n"
                    return
                data = response.json()

            candidates = data.get("candidates", [])
            if not candidates:
                yield f"data: {json.dumps({'type': 'error', 'content': 'No response'})}\n\n"
                return

            content = candidates[0].get("content", {})
            parts = content.get("parts", [])

            # Check for function calls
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
                tool_call_id = f"call_{tool_call_count}"
                tool_call_count += 1

                yield f"data: {json.dumps({'type': 'tool_call', 'name': tool_name, 'query': tool_args.get('query', '')})}\n\n"

                result = await _execute_search_tool(
                    db, workspace_uuid, client, tool_args.get("query", "")
                )

                yield f"data: {json.dumps({'type': 'tool_result', 'name': tool_name, 'found': 'не найдены' not in result.lower()})}\n\n"

                tool_result_messages = client.build_tool_result_messages(
                    provider, tool_call_id, tool_name, tool_args, result
                )
                messages.extend(tool_result_messages)
                continue
            else:
                # Final text response
                for chunk in text_content.split(". "):
                    if chunk.strip():
                        yield f"data: {json.dumps({'type': 'content', 'content': chunk + '. '})}\n\n"
                yield "data: [DONE]\n\n"
                return

        elif provider == "anthropic":
            timeout = httpx.Timeout(300.0)
            async with httpx.AsyncClient(timeout=timeout) as http_client:
                async with http_client.stream("POST", endpoint, json=payload, headers=headers) as response:
                    if response.status_code >= 400:
                        error_body = await response.aread()
                        error_text = error_body.decode("utf-8", errors="replace")
                        print(f"[DOC-CHAT] Anthropic API error {response.status_code}: {error_text}", flush=True)
                        yield f"data: {json.dumps({'type': 'error', 'content': f'API error: {error_text[:500]}'})}\n\n"
                        return

                    current_tool_use = None
                    tool_input_json = ""
                    text_content = ""

                    async for line in response.aiter_lines():
                        if not line.startswith("data: "):
                            continue
                        json_str = line[6:].strip()
                        if json_str == "[DONE]":
                            break
                        try:
                            event = json.loads(json_str)
                        except json.JSONDecodeError:
                            continue

                        event_type = event.get("type")

                        if event_type == "content_block_start":
                            block = event.get("content_block", {})
                            if block.get("type") == "tool_use":
                                current_tool_use = {
                                    "id": block.get("id"),
                                    "name": block.get("name"),
                                }
                                tool_input_json = ""
                                yield f"data: {json.dumps({'type': 'tool_call', 'name': block.get('name'), 'query': ''})}\n\n"

                        elif event_type == "content_block_delta":
                            delta = event.get("delta", {})
                            if delta.get("type") == "text_delta":
                                text = delta.get("text", "")
                                text_content += text
                                yield f"data: {json.dumps({'type': 'content', 'content': text})}\n\n"
                            elif delta.get("type") == "input_json_delta":
                                tool_input_json += delta.get("partial_json", "")

                        elif event_type == "content_block_stop":
                            if current_tool_use:
                                try:
                                    tool_args = json.loads(tool_input_json) if tool_input_json else {}
                                except json.JSONDecodeError:
                                    tool_args = {}

                                # Update the tool_call event with actual query
                                yield f"data: {json.dumps({'type': 'tool_call_update', 'name': current_tool_use['name'], 'query': tool_args.get('query', '')})}\n\n"

                                result = await _execute_search_tool(
                                    db, workspace_uuid, client, tool_args.get("query", "")
                                )

                                yield f"data: {json.dumps({'type': 'tool_result', 'name': current_tool_use['name'], 'found': 'не найдены' not in result.lower()})}\n\n"

                                tool_result_messages = client.build_tool_result_messages(
                                    provider,
                                    current_tool_use["id"],
                                    current_tool_use["name"],
                                    tool_args,
                                    result,
                                )
                                messages.extend(tool_result_messages)
                                current_tool_use = None

                        elif event_type == "message_stop":
                            if not current_tool_use and text_content:
                                yield "data: [DONE]\n\n"
                                return

                    # If we had a tool call, continue the loop
                    if current_tool_use is None and text_content:
                        yield "data: [DONE]\n\n"
                        return

        else:
            # OpenAI / DeepSeek streaming with tools
            timeout = httpx.Timeout(300.0)
            async with httpx.AsyncClient(timeout=timeout) as http_client:
                async with http_client.stream("POST", endpoint, json=payload, headers=headers) as response:
                    if response.status_code >= 400:
                        error_body = await response.aread()
                        error_text = error_body.decode("utf-8", errors="replace")
                        print(f"[DOC-CHAT] API error {response.status_code}: {error_text}", flush=True)
                        yield f"data: {json.dumps({'type': 'error', 'content': f'API error: {error_text[:500]}'})}\n\n"
                        return

                    tool_calls_in_progress: dict[int, dict] = {}
                    text_content = ""
                    finish_reason = None
                    reasoning_content = ""  # For DeepSeek Thinking Mode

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

                        # Handle text content
                        if delta.get("content"):
                            text = delta["content"]
                            text_content += text
                            yield f"data: {json.dumps({'type': 'content', 'content': text})}\n\n"

                        # Handle tool calls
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
                        for idx, tc in tool_calls_in_progress.items():
                            try:
                                tool_args = json.loads(tc["arguments"]) if tc["arguments"] else {}
                            except json.JSONDecodeError:
                                tool_args = {}

                            yield f"data: {json.dumps({'type': 'tool_call_update', 'name': tc['name'], 'query': tool_args.get('query', '')})}\n\n"

                            result = await _execute_search_tool(
                                db, workspace_uuid, client, tool_args.get("query", "")
                            )

                            yield f"data: {json.dumps({'type': 'tool_result', 'name': tc['name'], 'found': 'не найдены' not in result.lower()})}\n\n"

                            tool_result_messages = client.build_tool_result_messages(
                                provider,
                                tc["id"],
                                tc["name"],
                                tool_args,
                                result,
                                reasoning_content=reasoning_content if provider == "deepseek" else None,
                            )
                            messages.extend(tool_result_messages)

                        # Reset reasoning_content after using it
                        reasoning_content = ""

                        # Continue loop if we had tool calls
                        if tool_calls_in_progress:
                            continue

                    # Final response
                    if text_content or finish_reason == "stop":
                        yield "data: [DONE]\n\n"
                        return

    # Max iterations reached
    yield f"data: {json.dumps({'type': 'content', 'content': 'Превышен лимит итераций поиска.'})}\n\n"
    yield "data: [DONE]\n\n"


@router.post("/documentation-chat")
async def documentation_chat(
    payload: EdgeDocumentationChatRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    if not payload.question.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Question is required",
        )

    _, workspace_id = await _resolve_workspace_id(db, request, payload.workspace_id)
    try:
        workspace_uuid = uuid.UUID(workspace_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid workspace ID",
        ) from exc

    client = AIClient(db)

    messages = [
        {"role": "system", "content": _build_system_prompt()},
        *[
            {"role": item.role, "content": item.content}
            for item in (payload.chat_history or [])
        ],
        {"role": "user", "content": payload.question},
    ]

    return StreamingResponse(
        _stream_with_tools(db, workspace_uuid, client, messages),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
