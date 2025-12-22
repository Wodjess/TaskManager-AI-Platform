from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import text

from backend.db.session import SessionLocal
from backend.services.auth_db import ensure_super_admin, get_user_id_from_token
from backend.services.errors import ServiceError


@dataclass
class ChangePasswordResult:
    message: str
    user_id: str


class ChangeUserPasswordService:
    @classmethod
    def from_settings(cls) -> "ChangeUserPasswordService":
        return cls()

    async def change_password(
        self,
        token: str,
        target_user_id: str,
        new_password: str,
    ) -> ChangePasswordResult:
        if len(new_password) < 6:
            raise ServiceError(
                status_code=400,
                code="validation_error",
                message="Пароль должен содержать минимум 6 символов",
            )

        async with SessionLocal() as session:
            async with session.begin():
                request_user_id = await get_user_id_from_token(session, token)
                await ensure_super_admin(session, request_user_id)
                await self._update_user_password(session, target_user_id, new_password)

        return ChangePasswordResult(
            message="Пароль успешно изменен",
            user_id=target_user_id,
        )

    async def _update_user_password(
        self,
        session,
        target_user_id: str,
        new_password: str,
    ) -> None:
        result = await session.execute(
            text(
                """
                UPDATE auth.users
                SET encrypted_password = crypt(:password, gen_salt('bf')),
                    updated_at = now()
                WHERE id = :user_id
                """
            ),
            {"password": new_password, "user_id": target_user_id},
        )

        if result.rowcount == 0:
            raise ServiceError(
                status_code=400,
                code="validation_error",
                message="Пользователь не найден",
            )
