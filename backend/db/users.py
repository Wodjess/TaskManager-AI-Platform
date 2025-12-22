from __future__ import annotations

from typing import Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.db.models import AuthUser


async def get_user_by_user_id(db: AsyncSession, user_id: str) -> Optional[AuthUser]:
    result = await db.execute(select(AuthUser).where(AuthUser.user_id == user_id))
    return result.scalar_one_or_none()


async def create_user(db: AsyncSession, user_id: str, password_hash: str) -> AuthUser:
    user = AuthUser(user_id=user_id, password_hash=password_hash)
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


async def update_password(db: AsyncSession, user: AuthUser, password_hash: str) -> AuthUser:
    user.password_hash = password_hash
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


async def delete_user(db: AsyncSession, user: AuthUser) -> None:
    await db.delete(user)
    await db.commit()
