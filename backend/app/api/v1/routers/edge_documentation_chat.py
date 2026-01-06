from __future__ import annotations

import re
import uuid

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.deps import get_db
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.documentation_embedding import DocumentationEmbedding
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.edge_documentation_chat import (
    EdgeDocumentationChatRequest,
    EdgeDocumentationChatResponse,
)
from app.services.ai_client import AIClient

router = APIRouter(prefix="/edge", tags=["edge-documentation"])

ACTION_KEY = "documentation_chat"
QUERY_EXPANSION_ACTION_KEY = "documentation_query_expansion"
MAX_TOKENS = settings.documentation_chat_max_tokens
EXPANSION_MAX_TOKENS = settings.documentation_query_expansion_max_tokens
KEYWORD_MATCH_LIMIT = 1
SEMANTIC_MATCH_LIMIT = 10
MAX_DOCS = 11

STOP_WORDS = {
    "как",
    "что",
    "где",
    "когда",
    "почему",
    "зачем",
    "какой",
    "какая",
    "какие",
}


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


def _extract_keywords(question: str) -> list[str]:
    cleaned = re.sub(r"[^a-zа-яё0-9\s]", " ", question.lower())
    words = [word for word in cleaned.split() if len(word) > 3]
    keywords = [word for word in words if word not in STOP_WORDS]
    return keywords[:10]


def _build_system_prompt(docs_context: str) -> str:
    return (
        "Ты - ассистент для поиска информации в документации проектов. "
        "Твоя задача - отвечать на вопросы пользователей, используя только информацию "
        "из предоставленной документации.\n\n"
        "КОНТЕКСТ ДОКУМЕНТАЦИИ:\n"
        f"{docs_context}\n\n"
        "ИНСТРУКЦИИ:\n"
        "- Отвечай на русском языке\n"
        "- Используй ТОЛЬКО информацию из предоставленных документов\n"
        "- Если информации недостаточно для ответа, честно об этом скажи\n"
        "- Указывай источник информации (название файла документации)\n"
        "- Будь конкретным и точным\n"
        "- Если в документации есть примеры кода или конфигураций, приводи их в ответе"
    )


@router.post(
    "/documentation-chat",
    response_model=EdgeDocumentationChatResponse,
)
async def documentation_chat(
    payload: EdgeDocumentationChatRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeDocumentationChatResponse:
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

    expansion_messages = [
        {
            "role": "system",
            "content": (
                "Ты помогаешь улучшить поиск по документации. "
                "Перефразируй запрос пользователя 3-5 разными способами, "
                "используя синонимы и альтернативные формулировки. "
                "Верни только переформулировки, каждую с новой строки, "
                "без нумерации и дополнительных комментариев."
            ),
        },
        {"role": "user", "content": payload.question},
    ]

    expanded_query = payload.question
    try:
        expanded_text = await client.chat(
            action_key=QUERY_EXPANSION_ACTION_KEY,
            workspace_id=workspace_uuid,
            messages=expansion_messages,
            max_tokens=EXPANSION_MAX_TOKENS,
        )
        if expanded_text:
            expanded_query = f"{payload.question}\n{expanded_text.strip()}"
    except HTTPException as exc:
        if exc.status_code == status.HTTP_404_NOT_FOUND and "Secret" in str(exc.detail):
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Provider API key not configured",
            ) from exc
        raise

    embedding = await client.embed_text(
        action_key=ACTION_KEY,
        workspace_id=workspace_uuid,
        input_text=expanded_query,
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

    semantic_result = await db.execute(
        semantic_query,
        {
            "query_embedding_text": embedding_literal,
            "match_threshold": 0,
            "match_count": SEMANTIC_MATCH_LIMIT,
            "workspace_id": workspace_uuid,
        },
    )
    semantic_matches = [
        {
            "file_path": row["file_path"],
            "content": row["content"],
            "similarity": float(row["similarity"]),
            "match_type": "semantic",
        }
        for row in semantic_result.mappings().all()
    ]

    keywords = _extract_keywords(payload.question)
    keyword_matches: list[dict[str, object]] = []
    if keywords:
        conditions = [DocumentationEmbedding.content.ilike(f"%{kw}%") for kw in keywords]
        query = (
            select(DocumentationEmbedding.file_path, DocumentationEmbedding.content)
            .where(or_(*conditions))
            .where(DocumentationEmbedding.workspace_id == workspace_uuid)
            .limit(KEYWORD_MATCH_LIMIT)
        )
        keyword_result = await db.execute(query)
        for file_path, content in keyword_result.all():
            keyword_matches.append(
                {
                    "file_path": file_path,
                    "content": content,
                    "similarity": 0.3,
                    "match_type": "keyword",
                }
            )

    all_matches = semantic_matches + keyword_matches
    unique_docs: dict[str, dict[str, object]] = {}
    for doc in all_matches:
        file_path = str(doc["file_path"])
        existing = unique_docs.get(file_path)
        if not existing or float(doc["similarity"]) > float(existing["similarity"]):
            unique_docs[file_path] = doc

    relevant_docs = sorted(
        unique_docs.values(),
        key=lambda item: float(item["similarity"]),
        reverse=True,
    )[:MAX_DOCS]

    docs_context = "\n---\n".join(
        [
            f"\nДокумент {idx + 1} ({doc['file_path']}):\n{doc['content']}\n"
            for idx, doc in enumerate(relevant_docs)
        ]
    )

    messages = [
        {"role": "system", "content": _build_system_prompt(docs_context)},
        *[
            {"role": item.role, "content": item.content}
            for item in (payload.chat_history or [])
        ],
        {"role": "user", "content": payload.question},
    ]

    try:
        answer = await client.chat(
            action_key=ACTION_KEY,
            workspace_id=workspace_uuid,
            messages=messages,
            max_tokens=MAX_TOKENS,
        )
    except HTTPException as exc:
        if exc.status_code == status.HTTP_404_NOT_FOUND and "Secret" in str(exc.detail):
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Provider API key not configured",
            ) from exc
        raise

    if not answer:
        answer = (
            "Я не смог сформировать ответ на этот вопрос по доступной документации. "
            "Попробуй задать его иначе."
        )

    return EdgeDocumentationChatResponse(answer=answer)
