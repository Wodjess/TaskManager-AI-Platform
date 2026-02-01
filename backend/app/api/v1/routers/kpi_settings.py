from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_current_user, get_db
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.kpi_setting import KPISetting
from app.db.models.app_role import AppRole
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.kpi_settings import KPISettingsResponse, KPISettingsUpdateRequest

router = APIRouter(prefix="/kpi-settings", tags=["kpi-settings"])

ADMIN_ROLES = {AppRole.ADMIN}


async def _ensure_member(db: AsyncSession, user: AuthCredentials, workspace_id: str) -> None:
    if user.is_super_admin:
        return
    membership = await WorkspaceMember.fetch_member(db, user.id, workspace_id)
    if not membership:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")


async def _ensure_admin(db: AsyncSession, user: AuthCredentials, workspace_id: str) -> None:
    if user.is_super_admin:
        return
    membership = await WorkspaceMember.fetch_member(db, user.id, workspace_id)
    if not membership or membership.role not in ADMIN_ROLES:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin required")


@router.get("/{workspace_id}", response_model=KPISettingsResponse)
async def get_kpi_settings(
    workspace_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> KPISettingsResponse:
    await _ensure_member(db, current_user, workspace_id)

    result = await db.execute(
        select(KPISetting).where(KPISetting.workspace_id == workspace_id)
    )
    setting = result.scalars().first()
    if not setting:
        return KPISettingsResponse(
            workspace_id=workspace_id,
            hours_multiplier=1.0,
            work_start_hour=12,
            work_end_hour=20,
            show_salary=True,
        )
    return KPISettingsResponse(
        workspace_id=workspace_id,
        hours_multiplier=setting.hours_multiplier or 1.0,
        work_start_hour=setting.work_start_hour if setting.work_start_hour is not None else 12,
        work_end_hour=setting.work_end_hour if setting.work_end_hour is not None else 20,
        show_salary=setting.show_salary if setting.show_salary is not None else True,
    )


@router.post("/{workspace_id}", response_model=KPISettingsResponse)
async def upsert_kpi_settings(
    workspace_id: str,
    payload: KPISettingsUpdateRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> KPISettingsResponse:
    await _ensure_admin(db, current_user, workspace_id)

    result = await db.execute(
        select(KPISetting).where(KPISetting.workspace_id == workspace_id)
    )
    setting = result.scalars().first()
    if setting:
        setting.hours_multiplier = payload.hours_multiplier
        setting.work_start_hour = payload.work_start_hour
        setting.work_end_hour = payload.work_end_hour
        setting.show_salary = payload.show_salary
    else:
        setting = KPISetting(
            workspace_id=workspace_id,
            hours_multiplier=payload.hours_multiplier,
            work_start_hour=payload.work_start_hour,
            work_end_hour=payload.work_end_hour,
            show_salary=payload.show_salary,
        )
        db.add(setting)

    await db.commit()
    await db.refresh(setting)
    return KPISettingsResponse(
        workspace_id=workspace_id,
        hours_multiplier=setting.hours_multiplier,
        work_start_hour=setting.work_start_hour,
        work_end_hour=setting.work_end_hour,
        show_salary=setting.show_salary,
    )
