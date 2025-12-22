from __future__ import annotations

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.core.auth import get_auth_token
from app.db import admin as admin_db

router = APIRouter(tags=["admin"])


class ChangePasswordRequest(BaseModel):
    userId: str
    newPassword: str


class DeleteUserRequest(BaseModel):
    userId: str


@router.post("/change-user-password")
async def change_user_password(payload: ChangePasswordRequest, token: str | None = Depends(get_auth_token)):
    _ = token
    return admin_db.change_user_password(payload.userId, payload.newPassword)


@router.post("/delete-user")
async def delete_user(payload: DeleteUserRequest, token: str | None = Depends(get_auth_token)):
    _ = token
    return admin_db.delete_user(payload.userId)


@router.post("/increment-safety-scores")
async def increment_safety_scores(token: str | None = Depends(get_auth_token)):
    _ = token
    return admin_db.increment_safety_scores()
