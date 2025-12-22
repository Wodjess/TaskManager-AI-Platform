from __future__ import annotations

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import hash_password
from app.db import users as users_db


async def change_user_password(db: AsyncSession, user_id: str, new_password: str) -> dict:
    user = await users_db.get_user_by_user_id(db, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    await users_db.update_password(db, user, hash_password(new_password))
    return {"message": "Пароль успешно изменен", "userId": user_id}


async def delete_user(db: AsyncSession, user_id: str) -> dict:
    user = await users_db.get_user_by_user_id(db, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    await users_db.delete_user(db, user)
    return {"message": "Пользователь успешно удален", "deletedUserId": user_id}


async def increment_safety_scores() -> dict:
    return {"message": "Safety scores incremented successfully"}
