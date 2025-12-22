from __future__ import annotations

import os
from datetime import datetime, timezone
from typing import Optional

from fastapi import Depends, HTTPException, Request, status
from starlette.middleware.base import BaseHTTPMiddleware

from app.db import auth_sessions
from app.db.session import get_session

SESSION_TTL_SECONDS = 60 * 60 * 24
COOKIE_ALIASES = ("session_id", "auth_token")
COOKIE_NAME = "session_id"


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _get_cookie_secure() -> bool:
    value = os.getenv("AUTH_COOKIE_SECURE", "true").strip().lower()
    return value not in {"0", "false", "no"}


def _get_cookie_samesite() -> str:
    return os.getenv("AUTH_COOKIE_SAMESITE", "lax")


def get_cookie_settings() -> dict:
    return {
        "httponly": True,
        "secure": _get_cookie_secure(),
        "samesite": _get_cookie_samesite(),
        "max_age": SESSION_TTL_SECONDS,
    }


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


def get_auth_header(request: Request) -> Optional[str]:
    return getattr(request.state, "auth_header", None)


async def get_current_session(
    request: Request,
    db=Depends(get_session),
) -> auth_sessions.AuthSession:
    session_token = getattr(request.state, "session_token", None) or get_auth_cookie(request)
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
