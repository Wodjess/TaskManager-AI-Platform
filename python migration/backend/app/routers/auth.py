from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import COOKIE_NAME, SESSION_TTL_SECONDS, get_cookie_settings, get_current_session
from app.core.config import settings
from app.core.security import hash_password, verify_password
from app.db import auth_sessions
from app.db import users as users_db
from app.db.session import get_session
from app.schemas.common import MessageResponse

router = APIRouter(prefix="/auth", tags=["auth"])


class LoginRequest(BaseModel):
    user_id: str
    password: str


class SessionResponse(BaseModel):
    user_id: str
    session_id: str
    expires_at: datetime


@router.post("/login", response_model=SessionResponse)
async def login(payload: LoginRequest, response: Response, db: AsyncSession = Depends(get_session)) -> SessionResponse:
    user = await users_db.get_user_by_user_id(db, payload.user_id)
    if user is None:
        if not settings.auth_allow_signup and payload.user_id != settings.auth_bootstrap_user:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid credentials")
        if payload.user_id == settings.auth_bootstrap_user:
            if payload.password != settings.auth_bootstrap_password:
                raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid credentials")
            password_hash = hash_password(payload.password)
            user = await users_db.create_user(db, payload.user_id, password_hash)
        else:
            password_hash = hash_password(payload.password)
            user = await users_db.create_user(db, payload.user_id, password_hash)
    else:
        if not verify_password(payload.password, user.password_hash):
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid credentials")

    session = await auth_sessions.create_session(db, user.user_id, SESSION_TTL_SECONDS)
    cookie_settings = get_cookie_settings()
    response.set_cookie(
        key=COOKIE_NAME,
        value=session.token,
        max_age=SESSION_TTL_SECONDS,
        expires=SESSION_TTL_SECONDS,
        **cookie_settings,
    )
    return SessionResponse(user_id=session.user_id, session_id=session.token, expires_at=session.expires_at)


@router.post("/logout", response_model=MessageResponse)
async def logout(
    response: Response,
    session: auth_sessions.AuthSession = Depends(get_current_session),
    db: AsyncSession = Depends(get_session),
) -> MessageResponse:
    await auth_sessions.delete_session(db, session.token)
    cookie_settings = get_cookie_settings()
    response.delete_cookie(key=COOKIE_NAME, **cookie_settings)
    return MessageResponse(message="Logged out")


@router.get("/me", response_model=SessionResponse)
async def me(
    session: auth_sessions.AuthSession = Depends(get_current_session),
) -> SessionResponse:
    return SessionResponse(user_id=session.user_id, session_id=session.token, expires_at=session.expires_at)
