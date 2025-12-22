from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel

from backend.core.auth import COOKIE_NAME, SESSION_TTL_SECONDS, get_cookie_settings, get_current_session
from backend.db import auth_sessions
from backend.schemas.common import MessageResponse

router = APIRouter(prefix="/auth", tags=["auth"])


class LoginRequest(BaseModel):
    user_id: str


class SessionResponse(BaseModel):
    user_id: str
    session_id: str
    expires_at: datetime


@router.post("/login", response_model=SessionResponse)
async def login(payload: LoginRequest, response: Response) -> SessionResponse:
    session = auth_sessions.create_session(payload.user_id, SESSION_TTL_SECONDS)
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
) -> MessageResponse:
    auth_sessions.delete_session(session.token)
    cookie_settings = get_cookie_settings()
    response.delete_cookie(key=COOKIE_NAME, **cookie_settings)
    return MessageResponse(message="Logged out")


@router.get("/me", response_model=SessionResponse)
async def me(
    session: auth_sessions.AuthSession = Depends(get_current_session),
) -> SessionResponse:
    return SessionResponse(user_id=session.user_id, session_id=session.token, expires_at=session.expires_at)
