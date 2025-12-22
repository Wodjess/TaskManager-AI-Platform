from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import httpx

from backend.config import settings


@dataclass
class ServiceError(Exception):
    status_code: int
    code: str
    message: str


@dataclass
class ChangePasswordResult:
    message: str
    user_id: str


class ChangeUserPasswordService:
    def __init__(self, supabase_url: str, supabase_service_key: str) -> None:
        self.supabase_url = supabase_url.rstrip("/")
        self.supabase_service_key = supabase_service_key

    @classmethod
    def from_settings(cls) -> "ChangeUserPasswordService":
        return cls(
            supabase_url=settings.supabase_url,
            supabase_service_key=settings.supabase_service_role_key,
        )

    async def change_password(
        self,
        token: str,
        target_user_id: str,
        new_password: str,
    ) -> ChangePasswordResult:
        if not self.supabase_url or not self.supabase_service_key:
            raise ServiceError(
                status_code=500,
                code="config_error",
                message="Server configuration incomplete",
            )

        if len(new_password) < 6:
            raise ServiceError(
                status_code=400,
                code="validation_error",
                message="Пароль должен содержать минимум 6 символов",
            )

        async with httpx.AsyncClient(timeout=10.0) as client:
            request_user_id = await self._get_request_user_id(client, token)
            await self._ensure_super_admin(client, request_user_id)
            await self._update_user_password(client, target_user_id, new_password)

        return ChangePasswordResult(
            message="Пароль успешно изменен",
            user_id=target_user_id,
        )

    async def _get_request_user_id(self, client: httpx.AsyncClient, token: str) -> str:
        response = await client.get(
            f"{self.supabase_url}/auth/v1/user",
            headers={
                "Authorization": f"Bearer {token}",
                "apikey": self.supabase_service_key,
                "Content-Type": "application/json",
            },
        )

        if response.status_code != 200:
            raise ServiceError(status_code=401, code="unauthorized", message="Unauthorized")

        data = response.json()
        user_id = data.get("id")
        if not user_id:
            raise ServiceError(status_code=401, code="unauthorized", message="Unauthorized")

        return user_id

    async def _ensure_super_admin(self, client: httpx.AsyncClient, user_id: str) -> None:
        response = await client.get(
            f"{self.supabase_url}/rest/v1/user_roles",
            headers={
                "Authorization": f"Bearer {self.supabase_service_key}",
                "apikey": self.supabase_service_key,
                "Content-Type": "application/json",
            },
            params={
                "user_id": f"eq.{user_id}",
                "role": "eq.super_admin",
                "select": "id",
                "limit": "1",
            },
        )

        if response.status_code != 200:
            raise ServiceError(
                status_code=403,
                code="forbidden",
                message="Forbidden: Super Admin access required",
            )

        data = response.json()
        if not data:
            raise ServiceError(
                status_code=403,
                code="forbidden",
                message="Forbidden: Super Admin access required",
            )

    async def _update_user_password(
        self,
        client: httpx.AsyncClient,
        target_user_id: str,
        new_password: str,
    ) -> None:
        response = await client.put(
            f"{self.supabase_url}/auth/v1/admin/users/{target_user_id}",
            headers={
                "Authorization": f"Bearer {self.supabase_service_key}",
                "apikey": self.supabase_service_key,
                "Content-Type": "application/json",
            },
            json={"password": new_password},
        )

        if response.status_code >= 400:
            message = self._extract_error_message(response)
            raise ServiceError(
                status_code=500,
                code="supabase_error",
                message=f"Не удалось изменить пароль: {message}",
            )

    @staticmethod
    def _extract_error_message(response: httpx.Response) -> str:
        try:
            data: Any = response.json()
        except ValueError:
            return response.text

        if isinstance(data, dict):
            return data.get("message") or data.get("error_description") or str(data)

        return str(data)
