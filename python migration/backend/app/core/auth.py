from __future__ import annotations

from typing import Optional

from fastapi import Request
from starlette.middleware.base import BaseHTTPMiddleware


class AuthContextMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        auth_header = request.headers.get("authorization")
        token = None
        if auth_header and auth_header.lower().startswith("bearer "):
            token = auth_header.split(" ", 1)[1]

        request.state.auth_header = auth_header
        request.state.auth_token = token
        return await call_next(request)


def get_auth_token(request: Request) -> Optional[str]:
    return getattr(request.state, "auth_token", None)


def get_auth_header(request: Request) -> Optional[str]:
    return getattr(request.state, "auth_header", None)
