from __future__ import annotations

import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, require_super_admin
from app.db.models.ai_model_setting import AIModelSetting
from app.db.models.auth_credentials import AuthCredentials
from app.schemas.ai_model_setting import (
    AIModelSettingBulkCreateRequest,
    AIModelSettingCreateRequest,
    AIModelSettingResponse,
    AIModelSettingUpdateRequest,
)

router = APIRouter(prefix="/ai-model-settings", tags=["ai-model-settings"])


def _to_response(setting: AIModelSetting) -> AIModelSettingResponse:
    return AIModelSettingResponse(
        id=str(setting.id),
        workspace_id=str(setting.workspace_id) if setting.workspace_id else None,
        action_key=setting.action_key,
        action_name=setting.action_name,
        model_name=setting.model_name,
        api_endpoint=setting.api_endpoint,
        api_provider=setting.api_provider,
        updated_at=setting.updated_at.isoformat() if setting.updated_at else None,
    )


@router.get("")
async def list_ai_model_settings(
    workspace_id: str,
    db: AsyncSession = Depends(get_db),
    _current_user: AuthCredentials = Depends(require_super_admin),
) -> list[AIModelSettingResponse]:
    result = await db.execute(
        select(AIModelSetting)
        .where(AIModelSetting.workspace_id == workspace_id)
        .order_by(AIModelSetting.action_name)
    )
    settings = result.scalars().all()
    return [_to_response(setting) for setting in settings]


@router.post("/bulk")
async def bulk_create_ai_model_settings(
    payload: AIModelSettingBulkCreateRequest,
    db: AsyncSession = Depends(get_db),
    _current_user: AuthCredentials = Depends(require_super_admin),
) -> dict:
    if not payload.items:
        return {"status": "ok"}

    workspace_id = payload.items[0].workspace_id

    for item in payload.items:
        if item.workspace_id != workspace_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="All items must share workspace_id",
            )
        db.add(
            AIModelSetting(
                workspace_id=item.workspace_id,
                action_key=item.action_key,
                action_name=item.action_name,
                model_name=item.model_name,
                api_endpoint=item.api_endpoint,
                api_provider=item.api_provider,
            )
        )

    await db.commit()
    return {"status": "ok"}


@router.patch("/{setting_id}", response_model=AIModelSettingResponse)
async def update_ai_model_setting(
    setting_id: str,
    payload: AIModelSettingUpdateRequest,
    db: AsyncSession = Depends(get_db),
    _current_user: AuthCredentials = Depends(require_super_admin),
) -> AIModelSettingResponse:
    try:
        setting_uuid = uuid.UUID(setting_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid setting") from exc

    setting = await db.get(AIModelSetting, setting_uuid)
    if not setting:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Setting not found")

    updates = payload.model_dump(exclude_unset=True)
    if "updated_at" in updates and updates["updated_at"]:
        updates["updated_at"] = datetime.fromisoformat(updates["updated_at"])
    if "updated_at" not in updates:
        updates["updated_at"] = datetime.now(timezone.utc)
    for key, value in updates.items():
        setattr(setting, key, value)

    await db.commit()
    await db.refresh(setting)
    return _to_response(setting)
