from __future__ import annotations

from datetime import date as date_type

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_current_user, get_db
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.daily_summary import DailySummary
from app.db.models.user_role import UserRole
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.daily_summary import DailySummaryCacheResponse

router = APIRouter(prefix="/daily-summaries", tags=["daily-summaries"])


async def _ensure_member(
    db: AsyncSession, user: AuthCredentials, workspace_id: str
) -> None:
    role = await UserRole.fetch_primary_role(db, user.id)
    if role == "super_admin":
        return
    membership = await WorkspaceMember.fetch_member(db, user.id, workspace_id)
    if not membership:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")


@router.get("")
async def get_daily_summary_cache(
    workspace_id: str,
    date: str,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> DailySummaryCacheResponse:
    await _ensure_member(db, current_user, workspace_id)

    try:
        target_date = date_type.fromisoformat(date)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid date format"
        ) from exc

    result = await db.execute(
        select(DailySummary).where(
            DailySummary.workspace_id == workspace_id, DailySummary.date == target_date
        )
    )
    summary = result.scalars().first()
    if not summary:
        return DailySummaryCacheResponse(summary_data=None, updated_at=None)

    return DailySummaryCacheResponse(
        summary_data=summary.summary_data, updated_at=summary.updated_at
    )
