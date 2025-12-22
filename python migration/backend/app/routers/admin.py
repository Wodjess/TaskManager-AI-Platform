from __future__ import annotations

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import get_auth_token
from app.db import admin as admin_db
from app.db.session import get_session

router = APIRouter(tags=["admin"])


class ChangePasswordRequest(BaseModel):
    userId: str
    newPassword: str


class DeleteUserRequest(BaseModel):
    userId: str


@router.post("/change-user-password")
async def change_user_password(
    payload: ChangePasswordRequest,
    token: str | None = Depends(get_auth_token),
    db: AsyncSession = Depends(get_session),
):
    _ = token
    return await admin_db.change_user_password(db, payload.userId, payload.newPassword)


@router.post("/delete-user")
async def delete_user(
    payload: DeleteUserRequest,
    token: str | None = Depends(get_auth_token),
    db: AsyncSession = Depends(get_session),
):
    _ = token
    return await admin_db.delete_user(db, payload.userId)


@router.post("/increment-safety-scores")
async def increment_safety_scores(token: str | None = Depends(get_auth_token)):
    _ = token
    return await admin_db.increment_safety_scores()
