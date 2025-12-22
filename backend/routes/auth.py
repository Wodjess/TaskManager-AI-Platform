from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from backend.core.auth import (
    COOKIE_NAME,
    SESSION_TTL_SECONDS,
    get_cookie_settings,
    get_current_session,
    hash_password,
    validate_password,
    verify_password,
)
from backend.db import auth_sessions, users
from backend.db.session import get_session
from backend.schemas.common import MessageResponse

router = APIRouter(prefix="/auth", tags=["auth"])


class RegisterRequest(BaseModel):
    user_id: str
    password: str


class LoginRequest(BaseModel):
    user_id: str
    password: str


class SessionResponse(BaseModel):
    user_id: str
    session_id: str
    expires_at: datetime


@router.post("/login", response_model=SessionResponse)
async def login(
    payload: LoginRequest,
    response: Response,
    db: AsyncSession = Depends(get_session),
) -> SessionResponse:
    user_id = payload.user_id.strip()
    if not user_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="User ID is required")
    user = await users.get_user_by_user_id(db, user_id)
    if not user or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid credentials")
    session = await auth_sessions.create_session(db, user_id, SESSION_TTL_SECONDS)
    cookie_settings = get_cookie_settings()
    response.set_cookie(
        key=COOKIE_NAME,
        value=session.token,
        max_age=SESSION_TTL_SECONDS,
        expires=SESSION_TTL_SECONDS,
        **cookie_settings,
    )
    return SessionResponse(user_id=session.user_id, session_id=session.token, expires_at=session.expires_at)


@router.post("/register", response_model=SessionResponse, status_code=status.HTTP_201_CREATED)
async def register(
    payload: RegisterRequest,
    response: Response,
    db: AsyncSession = Depends(get_session),
) -> SessionResponse:
    user_id = payload.user_id.strip()
    if not user_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="User ID is required")
    validate_password(payload.password)
    if await users.get_user_by_user_id(db, user_id):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="User already exists")
    await users.create_user(db, user_id, hash_password(payload.password))
    session = await auth_sessions.create_session(db, user_id, SESSION_TTL_SECONDS)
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
