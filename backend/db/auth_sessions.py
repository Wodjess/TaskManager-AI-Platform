from __future__ import annotations

import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.db.models import AuthSession


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


async def create_session(db: AsyncSession, user_id: str, ttl_seconds: int) -> AuthSession:
    token = secrets.token_urlsafe(32)
    now = _utc_now()
    expires_at = now + timedelta(seconds=ttl_seconds)
    session = AuthSession(
        token=token,
        user_id=user_id,
        expires_at=expires_at,
        created_at=now,
    )
    db.add(session)
    await db.commit()
    await db.refresh(session)
    return session


async def get_session(db: AsyncSession, token: str) -> Optional[AuthSession]:
    result = await db.execute(select(AuthSession).where(AuthSession.token == token))
    return result.scalar_one_or_none()


async def delete_session(db: AsyncSession, token: str) -> None:
    await db.execute(delete(AuthSession).where(AuthSession.token == token))
    await db.commit()


async def delete_expired_sessions(db: AsyncSession, reference_time: Optional[datetime] = None) -> int:
    if reference_time is None:
        reference_time = _utc_now()
    result = await db.execute(delete(AuthSession).where(AuthSession.expires_at <= reference_time))
    await db.commit()
    return result.rowcount or 0
