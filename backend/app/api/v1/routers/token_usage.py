from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_current_user, get_db
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.token_usage_log import TokenUsageLog
from app.db.models.user_role import UserRole
from app.db.models.workspace_member import WorkspaceMember

router = APIRouter(prefix="/token-usage", tags=["token-usage"])

ADMIN_ROLES = {"workspace_admin", "admin"}


async def _ensure_admin(
    db: AsyncSession, user: AuthCredentials, workspace_id: str
) -> None:
    role = await UserRole.fetch_primary_role(db, user.id)
    if role == "super_admin":
        return
    membership = await WorkspaceMember.fetch_member(db, user.id, workspace_id)
    if not membership or membership.role not in ADMIN_ROLES:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin required")


@router.get("")
async def list_token_usage(
    workspace_id: str,
    from_: str = Query(..., alias="from"),
    to: str = Query(...),
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> list[dict]:
    await _ensure_admin(db, current_user, workspace_id)

    try:
        start = datetime.fromisoformat(from_)
        end = datetime.fromisoformat(to)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid date format"
        ) from exc

    result = await db.execute(
        select(TokenUsageLog)
        .where(TokenUsageLog.workspace_id == workspace_id)
        .where(TokenUsageLog.created_at >= start)
        .where(TokenUsageLog.created_at <= end)
    )

    return [
        {
            "action_key": record.action_key,
            "model_name": record.model_name,
            "prompt_tokens": record.prompt_tokens,
            "completion_tokens": record.completion_tokens,
            "total_tokens": record.total_tokens,
        }
        for record in result.scalars().all()
    ]
