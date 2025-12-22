from __future__ import annotations

from typing import Any

import jwt
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from backend.config import settings
from backend.services.errors import ServiceError


def _decode_token(token: str) -> dict[str, Any]:
    if not token:
        raise ServiceError(status_code=401, code="unauthorized", message="Unauthorized")

    options = {"verify_aud": False}
    secret = settings.supabase_jwt_secret
    if not secret:
        options["verify_signature"] = False
    try:
        payload = jwt.decode(token, secret or "", algorithms=["HS256"], options=options)
    except jwt.PyJWTError as exc:
        raise ServiceError(status_code=401, code="unauthorized", message="Unauthorized") from exc

    if not isinstance(payload, dict):
        raise ServiceError(status_code=401, code="unauthorized", message="Unauthorized")
    return payload


async def get_user_id_from_token(session: AsyncSession, token: str) -> str:
    payload = _decode_token(token)
    user_id = payload.get("sub") or payload.get("user_id")
    if not user_id:
        raise ServiceError(status_code=401, code="unauthorized", message="Unauthorized")

    result = await session.execute(text("SELECT id FROM auth.users WHERE id = :user_id"), {"user_id": user_id})
    if not result.scalar_one_or_none():
        raise ServiceError(status_code=401, code="unauthorized", message="Unauthorized")

    return str(user_id)


async def ensure_super_admin(session: AsyncSession, user_id: str) -> None:
    result = await session.execute(text("SELECT public.is_super_admin(:user_id)"), {"user_id": user_id})
    is_super_admin = result.scalar_one_or_none()
    if not is_super_admin:
        raise ServiceError(
            status_code=403,
            code="forbidden",
            message="Forbidden: Super Admin access required",
        )
