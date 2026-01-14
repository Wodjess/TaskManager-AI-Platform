from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_current_user, get_db
from app.db.models.ai_writer_setting import AIWriterSetting
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.app_role import AppRole
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.ai_writer_setting import AIWriterSettingResponse, AIWriterSettingUpdateRequest

router = APIRouter(prefix="/ai-writer-settings", tags=["ai-writer-settings"])

ADMIN_ROLES = {AppRole.ADMIN}


def _to_response(setting: AIWriterSetting) -> AIWriterSettingResponse:
    return AIWriterSettingResponse(
        id=str(setting.id),
        workspace_id=str(setting.workspace_id) if setting.workspace_id else None,
        days_period=setting.days_period,
        enabled=setting.enabled,
        updated_at=setting.updated_at.isoformat() if setting.updated_at else None,
        last_run_at=setting.last_run_at.isoformat() if setting.last_run_at else None,
    )


async def _ensure_admin_access(
    db: AsyncSession, user: AuthCredentials, workspace_id: str
) -> None:
    if user.is_super_admin:
        return
    membership = await WorkspaceMember.fetch_member(db, user.id, workspace_id)
    if not membership or membership.role not in ADMIN_ROLES:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin required")


@router.get("/{workspace_id}")
async def get_ai_writer_settings(
    workspace_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> AIWriterSettingResponse | None:
    await _ensure_admin_access(db, current_user, workspace_id)

    result = await db.execute(
        select(AIWriterSetting).where(AIWriterSetting.workspace_id == workspace_id)
    )
    setting = result.scalars().first()
    return _to_response(setting) if setting else None


@router.post("/{workspace_id}")
async def upsert_ai_writer_settings(
    workspace_id: str,
    payload: AIWriterSettingUpdateRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> AIWriterSettingResponse:
    await _ensure_admin_access(db, current_user, workspace_id)

    result = await db.execute(
        select(AIWriterSetting).where(AIWriterSetting.workspace_id == workspace_id)
    )
    setting = result.scalars().first()
    if setting:
        updates = payload.model_dump(exclude_unset=True)
        for key, value in updates.items():
            setattr(setting, key, value)
        setting.updated_at = datetime.now(timezone.utc)
    else:
        setting = AIWriterSetting(
            workspace_id=workspace_id,
            days_period=payload.days_period or 7,
            enabled=payload.enabled if payload.enabled is not None else False,
        )
        db.add(setting)

    await db.commit()
    await db.refresh(setting)
    return _to_response(setting)
