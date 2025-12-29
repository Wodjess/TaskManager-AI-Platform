from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.user_role import UserRole
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.edge_chat_about_commits import (
    EdgeChatAboutCommitsRequest,
    EdgeChatAboutCommitsResponse,
)
from app.services.ai_client import AIClient

router = APIRouter(prefix="/edge", tags=["edge-ai"])

ACTION_KEY = "commits_chat"
MAX_TOKENS = 6000

EMPTY_ANSWER_FALLBACK = (
    "Извини, я не смог сформировать содержательный ответ по этим коммитам. "
    "Попробуй переформулировать вопрос или уточнить, что именно нужно проанализировать."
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
    role = await UserRole.fetch_primary_role(db, user.id)
    if role != "super_admin":
        membership = await WorkspaceMember.fetch_member(
            db, user.id, str(resolved_workspace_id)
        )
        if not membership:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="User is not part of the workspace",
            )
    return user, str(resolved_workspace_id)


def _build_commits_context(commits: list) -> str:
    return "\n\n".join(
        [
            "\n".join(
                [
                    f"Commit: {commit.sha[:7]}",
                    f"Repository: {commit.repository}",
                    f"Branch: {commit.branch}",
                    f"Date: {commit.date}",
                    f"Message: {commit.message}",
                    (
                        "\nCode changes:\n" + commit.diff
                        if commit.diff
                        else ""
                    ),
                    "---",
                ]
            ).strip()
            for commit in commits
        ]
    )


def _build_system_prompt(username: str, date: str, commits_context: str) -> str:
    return (
        "Ты помощник администратора для анализа работы разработчика.\n"
        f"У тебя есть полный контекст коммитов сотрудника {username} за {date}.\n\n"
        "Твоя задача:\n"
        "- Отвечать на вопросы администратора о работе разработчика\n"
        "- Анализировать код, изменения, паттерны работы\n"
        "- Выявлять потенциальные проблемы или хорошие практики\n"
        "- Отвечать кратко, но информативно на русском языке\n\n"
        "Контекст коммитов:\n"
        f"{commits_context}"
    )


@router.post(
    "/chat-about-commits",
    response_model=EdgeChatAboutCommitsResponse,
)
async def chat_about_commits(
    payload: EdgeChatAboutCommitsRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeChatAboutCommitsResponse:
    if (
        not payload.username
        or not payload.date
        or not payload.question
        or not payload.commits
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Missing required parameters",
        )

    _, workspace_id = await _resolve_workspace_id(db, request, payload.workspace_id)
    try:
        workspace_uuid = uuid.UUID(workspace_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid workspace ID",
        ) from exc

    commits_context = _build_commits_context(payload.commits)
    system_prompt = _build_system_prompt(payload.username, payload.date, commits_context)

    messages = [
        {"role": "system", "content": system_prompt},
        *[
            {"role": item.role, "content": item.content}
            for item in (payload.chat_history or [])
        ],
        {"role": "user", "content": payload.question},
    ]

    client = AIClient(db)
    answer = ""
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
        if exc.status_code == status.HTTP_502_BAD_GATEWAY and "empty response" in str(
            exc.detail
        ):
            answer = EMPTY_ANSWER_FALLBACK
        else:
            raise

    if not answer.strip():
        answer = EMPTY_ANSWER_FALLBACK

    return EdgeChatAboutCommitsResponse(answer=answer)
