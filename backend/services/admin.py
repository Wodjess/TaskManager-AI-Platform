from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Optional

import httpx

from backend.config import settings
from backend.services.change_user_password import ServiceError


@dataclass
class DeleteUserResult:
    message: str
    deleted_user_id: str


@dataclass
class IncrementSafetyScoresResult:
    message: str


class DeleteUserService:
    def __init__(self, supabase_url: str, supabase_service_key: str) -> None:
        self.supabase_url = supabase_url.rstrip("/")
        self.supabase_service_key = supabase_service_key

    @classmethod
    def from_settings(cls) -> "DeleteUserService":
        return cls(
            supabase_url=settings.supabase_url,
            supabase_service_key=settings.supabase_service_role_key,
        )

    async def delete_user(self, token: str, target_user_id: str) -> DeleteUserResult:
        if not self.supabase_url or not self.supabase_service_key:
            raise ServiceError(
                status_code=500,
                code="config_error",
                message="Server configuration incomplete",
            )

        if not target_user_id:
            raise ServiceError(
                status_code=400,
                code="validation_error",
                message="ID пользователя обязателен",
            )

        async with httpx.AsyncClient(timeout=10.0) as client:
            request_user_id = await self._get_request_user_id(client, token)
            if request_user_id == target_user_id:
                raise ServiceError(
                    status_code=400,
                    code="validation_error",
                    message="Нельзя удалить самого себя",
                )
            await self._ensure_super_admin(client, request_user_id)
            await self._cleanup_related_records(client, target_user_id)
            await self._delete_auth_user(client, target_user_id)

        return DeleteUserResult(
            message="Пользователь успешно удален",
            deleted_user_id=target_user_id,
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

    async def _cleanup_related_records(self, client: httpx.AsyncClient, target_user_id: str) -> None:
        for table in ("workspace_members", "user_roles", "profiles"):
            await client.delete(
                f"{self.supabase_url}/rest/v1/{table}",
                headers={
                    "Authorization": f"Bearer {self.supabase_service_key}",
                    "apikey": self.supabase_service_key,
                    "Content-Type": "application/json",
                },
                params={"user_id": f"eq.{target_user_id}"},
            )

    async def _delete_auth_user(self, client: httpx.AsyncClient, target_user_id: str) -> None:
        response = await client.delete(
            f"{self.supabase_url}/auth/v1/admin/users/{target_user_id}",
            headers={
                "Authorization": f"Bearer {self.supabase_service_key}",
                "apikey": self.supabase_service_key,
                "Content-Type": "application/json",
            },
        )

        if response.status_code < 400:
            return

        message = self._extract_error_message(response)
        if "User not found" in message:
            return

        raise ServiceError(
            status_code=500,
            code="supabase_error",
            message=f"Не удалось удалить пользователя: {message}",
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


class IncrementSafetyScoresService:
    def __init__(self, supabase_url: str, supabase_service_key: str, cron_secret: Optional[str]) -> None:
        self.supabase_url = supabase_url.rstrip("/")
        self.supabase_service_key = supabase_service_key
        self.cron_secret = cron_secret

    @classmethod
    def from_settings(cls) -> "IncrementSafetyScoresService":
        return cls(
            supabase_url=settings.supabase_url,
            supabase_service_key=settings.supabase_service_role_key,
            cron_secret=settings.cron_secret,
        )

    async def increment(self, token: Optional[str], cron_secret: Optional[str]) -> IncrementSafetyScoresResult:
        if not self.supabase_url or not self.supabase_service_key:
            raise ServiceError(
                status_code=500,
                code="config_error",
                message="Server configuration incomplete",
            )

        async with httpx.AsyncClient(timeout=10.0) as client:
            await self._authorize(client, token, cron_secret)
            await self._run_increment_rpc(client)

        return IncrementSafetyScoresResult(message="Safety scores incremented successfully")

    async def _authorize(
        self,
        client: httpx.AsyncClient,
        token: Optional[str],
        cron_secret: Optional[str],
    ) -> None:
        if cron_secret and self.cron_secret and cron_secret == self.cron_secret:
            return

        if not token:
            raise ServiceError(status_code=401, code="unauthorized", message="Unauthorized")

        user_id = await self._get_request_user_id(client, token)
        await self._ensure_super_admin(client, user_id)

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

    async def _run_increment_rpc(self, client: httpx.AsyncClient) -> None:
        response = await client.post(
            f"{self.supabase_url}/rest/v1/rpc/increment_monthly_safety_scores",
            headers={
                "Authorization": f"Bearer {self.supabase_service_key}",
                "apikey": self.supabase_service_key,
                "Content-Type": "application/json",
            },
            json={},
        )

        if response.status_code >= 400:
            message = self._extract_error_message(response)
            raise ServiceError(
                status_code=500,
                code="supabase_error",
                message=message or "Failed to increment safety scores",
            )

    @staticmethod
    def _extract_error_message(response: httpx.Response) -> str:
        try:
            data: Any = response.json()
        except ValueError:
            return response.text

        if isinstance(data, dict):
            return data.get("message") or data.get("error") or data.get("error_description") or str(data)

        return str(data)
