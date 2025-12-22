from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

import bcrypt
from fastapi import Depends, HTTPException, Request, status
from starlette.middleware.base import BaseHTTPMiddleware

from backend.db import auth_sessions
from backend.db.session import get_session
from backend.config import settings

SESSION_TTL_SECONDS = settings.auth_session_ttl_seconds
COOKIE_NAME = "session_id"
COOKIE_ALIASES = ("session_id", "auth_token")
MIN_PASSWORD_LENGTH = 8


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def get_cookie_settings() -> dict:
    cookie_settings: dict[str, Optional[str] | bool] = {
        "httponly": True,
        "secure": settings.auth_cookie_secure,
        "samesite": settings.auth_cookie_samesite,
    }
    if settings.auth_cookie_domain:
        cookie_settings["domain"] = settings.auth_cookie_domain
    return cookie_settings


class AuthContextMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        auth_header = request.headers.get("authorization")
        token = None
        if auth_header and auth_header.lower().startswith("bearer "):
            token = auth_header.split(" ", 1)[1]

        session_token = get_auth_cookie(request)

        request.state.auth_header = auth_header
        request.state.auth_token = token
        request.state.session_token = session_token
        return await call_next(request)


def get_auth_cookie(request: Request) -> Optional[str]:
    for cookie_name in COOKIE_ALIASES:
        value = request.cookies.get(cookie_name)
        if value:
            return value
    return None


def get_auth_token(request: Request) -> Optional[str]:
    return getattr(request.state, "auth_token", None)


async def get_current_session(
    request: Request,
    db=Depends(get_session),
) -> auth_sessions.AuthSession:
    session_token = getattr(request.state, "session_token", None) or get_auth_token(request)
    if not session_token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing session")
    await auth_sessions.delete_expired_sessions(db)
    session = await auth_sessions.get_session(db, session_token)
    if not session:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid session")
    if session.expires_at <= _utc_now():
        await auth_sessions.delete_session(db, session_token)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session expired")
    return session


async def get_current_user(request: Request) -> dict[str, str]:
    session = await get_current_session(request)
    return {"user_id": session.user_id, "session_id": session.token}


def validate_password(password: str) -> None:
    if not password or len(password.strip()) < MIN_PASSWORD_LENGTH:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Password must be at least {MIN_PASSWORD_LENGTH} characters long",
        )


def hash_password(password: str) -> str:
    hashed = bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt())
    return hashed.decode("utf-8")


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode("utf-8"), password_hash.encode("utf-8"))
    except ValueError:
        return False
