from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, get_current_user
from app.db.models.ai_model_setting import AIModelSetting
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.user_role import UserRole
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.ai import ChatRequest, ChatResponse, ChangeModelRequest, ChangeModelResponse
from app.services.ai_client import AIClient

router = APIRouter(tags=["ai-client"])

ADMIN_ROLES = {"workspace_admin", "admin"}


@router.post("/chat", response_model=ChatResponse)
async def chat_endpoint(
    payload: ChatRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> ChatResponse:
    role = await UserRole.fetch_primary_role(db, current_user.id)
    if role != "super_admin":
        membership = await WorkspaceMember.fetch_member(
            db, current_user.id, str(payload.workspace_uuid)
        )
        if not membership:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")

    client = AIClient(db)
    try:
        answer = await client.chat(
            action_key=payload.task,
            workspace_id=payload.workspace_uuid,
            messages=[msg.model_dump() for msg in payload.messages],
            max_tokens=payload.max_tokens,
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=str(exc),
        ) from exc

    return ChatResponse(answer=answer)


@router.post("/changeModel", response_model=ChangeModelResponse)
async def change_model(
    payload: ChangeModelRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> ChangeModelResponse:
    # SEC-005: access token must be supplied via Authorization: Bearer <jwt>

    role = await UserRole.fetch_primary_role(db, current_user.id)
    if role != "super_admin":
        membership = await WorkspaceMember.fetch_member(
            db, current_user.id, str(payload.workspace_uuid)
        )
        if not membership or membership.role not in ADMIN_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN, detail="Admin required"
            )

    setting = AIModelSetting(
        workspace_id=payload.workspace_uuid,
        action_key=payload.action_key,
        action_name=payload.action_key,
        model_name=payload.model_name,
        api_endpoint=payload.api_endpoint,
        api_provider=payload.provider,
    )

    existing = await db.execute(
        select(AIModelSetting).where(
            AIModelSetting.workspace_id == payload.workspace_uuid,
            AIModelSetting.action_key == payload.action_key,
        )
    )
    existing_setting = existing.scalars().first()

    if existing_setting:
        existing_setting.model_name = payload.model_name
        existing_setting.api_endpoint = payload.api_endpoint
        existing_setting.api_provider = payload.provider
    else:
        db.add(setting)

    await db.commit()

    return ChangeModelResponse(message="Model settings updated")
