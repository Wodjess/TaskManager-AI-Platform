from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

from sqlalchemy import text

from backend.db.session import SessionLocal
from backend.services.auth_db import ensure_super_admin, get_user_id_from_token
from backend.services.errors import ServiceError


@dataclass
class DeleteUserResult:
    message: str
    deleted_user_id: str


@dataclass
class IncrementSafetyScoresResult:
    message: str


class DeleteUserService:
    @classmethod
    def from_settings(cls) -> "DeleteUserService":
        return cls()

    async def delete_user(self, token: str, target_user_id: str) -> DeleteUserResult:
        if not target_user_id:
            raise ServiceError(
                status_code=400,
                code="validation_error",
                message="ID пользователя обязателен",
            )

        async with SessionLocal() as session:
            async with session.begin():
                request_user_id = await get_user_id_from_token(session, token)
                if request_user_id == target_user_id:
                    raise ServiceError(
                        status_code=400,
                        code="validation_error",
                        message="Нельзя удалить самого себя",
                    )
                await ensure_super_admin(session, request_user_id)
                await self._cleanup_related_records(session, target_user_id)
                await self._delete_auth_user(session, target_user_id)

        return DeleteUserResult(
            message="Пользователь успешно удален",
            deleted_user_id=target_user_id,
        )

    async def _cleanup_related_records(self, session, target_user_id: str) -> None:
        for table in ("workspace_members", "user_roles", "profiles"):
            await session.execute(
                text(f"DELETE FROM public.{table} WHERE user_id = :user_id"),
                {"user_id": target_user_id},
            )

    async def _delete_auth_user(self, session, target_user_id: str) -> None:
        result = await session.execute(
            text("DELETE FROM auth.users WHERE id = :user_id"),
            {"user_id": target_user_id},
        )

        if result.rowcount == 0:
            return


class IncrementSafetyScoresService:
    def __init__(self, cron_secret: Optional[str]) -> None:
        self.cron_secret = cron_secret

    @classmethod
    def from_settings(cls) -> "IncrementSafetyScoresService":
        from backend.config import settings

        return cls(cron_secret=settings.cron_secret)

    async def increment(self, token: Optional[str], cron_secret: Optional[str]) -> IncrementSafetyScoresResult:
        async with SessionLocal() as session:
            async with session.begin():
                await self._authorize(session, token, cron_secret)
                await self._run_increment_rpc(session)

        return IncrementSafetyScoresResult(message="Safety scores incremented successfully")

    async def _authorize(
        self,
        session,
        token: Optional[str],
        cron_secret: Optional[str],
    ) -> None:
        if cron_secret and self.cron_secret and cron_secret == self.cron_secret:
            return

        if not token:
            raise ServiceError(status_code=401, code="unauthorized", message="Unauthorized")

        user_id = await get_user_id_from_token(session, token)
        await ensure_super_admin(session, user_id)

    async def _run_increment_rpc(self, session) -> None:
        await session.execute(text("SELECT public.increment_monthly_safety_scores()"))
