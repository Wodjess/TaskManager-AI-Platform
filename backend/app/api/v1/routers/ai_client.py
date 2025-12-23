from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db
from app.core.security import decode_token
from app.db.models.ai_model_setting import AIModelSetting
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.ai import (
    ChangeModelRequest,
    ChangeModelResponse,
    ChatRequest,
    ChatResponse,
)
from app.services.ai_client import AIClient

router = APIRouter(tags=["ai"])


async def _get_user_from_token(db: AsyncSession, token: str) -> AuthCredentials:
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
    return user


async def _require_workspace_admin(
    db: AsyncSession, user_id: str, workspace_id: str
) -> None:
    result = await db.execute(
        select(WorkspaceMember).where(
            WorkspaceMember.user_id == user_id,
            WorkspaceMember.workspace_id == workspace_id,
        )
    )
    membership = result.scalars().first()
    if not membership or membership.role not in {"workspace_admin", "admin"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Workspace admin required"
        )


@router.post("/chat", response_model=ChatResponse)
async def chat(
    payload: ChatRequest,
    db: AsyncSession = Depends(get_db),
) -> ChatResponse:
    workspace = await db.get(Workspace, payload.workspace_uuid)
    if not workspace:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found"
        )

    client = AIClient(db)
    answer = await client.chat(
        action_key=payload.task,
        workspace_id=payload.workspace_uuid,
        messages=[message.model_dump() for message in payload.messages],
        max_tokens=payload.max_tokens,
    )
    return ChatResponse(answer=answer)


@router.post("/changeModel", response_model=ChangeModelResponse)
async def change_model(
    payload: ChangeModelRequest,
    db: AsyncSession = Depends(get_db),
) -> ChangeModelResponse:
    user = await _get_user_from_token(db, payload.access_token)
    await _require_workspace_admin(db, user.id, str(payload.workspace_uuid))

    workspace = await db.get(Workspace, payload.workspace_uuid)
    if not workspace:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found"
        )

    result = await db.execute(
        select(AIModelSetting).where(
            AIModelSetting.workspace_id == payload.workspace_uuid,
            AIModelSetting.action_key == payload.action_key,
        )
    )
    settings = result.scalars().first()
    now = datetime.now(timezone.utc)
    if settings:
        settings.model_name = payload.model_name
        settings.api_endpoint = payload.api_endpoint
        settings.api_provider = payload.provider.lower()
        settings.updated_at = now
    else:
        settings = AIModelSetting(
            workspace_id=payload.workspace_uuid,
            action_key=payload.action_key,
            action_name=payload.action_key,
            model_name=payload.model_name,
            api_endpoint=payload.api_endpoint,
            api_provider=payload.provider.lower(),
            created_at=now,
            updated_at=now,
        )
        db.add(settings)

    await db.commit()
    return ChangeModelResponse(message="Task Complete")
