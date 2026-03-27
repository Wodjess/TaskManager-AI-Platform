from __future__ import annotations

import asyncio
import hashlib
import os
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, get_current_user
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.app_role import AppRole
from app.db.models.workspace_member import WorkspaceMember
from app.db.models.workspace_secret import WorkspaceSecret
from app.schemas.workspace_secret import (
    WorkspaceSecretDiagnoseRequest,
    WorkspaceSecretDiagnoseResponse,
    WorkspaceSecretLookupRequest,
    WorkspaceSecretLookupResponse,
    WorkspaceSecretUpsertRequest,
)

router = APIRouter(prefix="/workspace-secrets", tags=["workspace-secrets"])

ADMIN_ROLES = {AppRole.ADMIN}


def _serialize_secret(secret: WorkspaceSecret) -> dict:
    return {
        "id": str(secret.id),
        "workspace_id": str(secret.workspace_id),
        "secret_key": secret.secret_key,
        "created_at": secret.created_at,
        "updated_at": secret.updated_at,
    }


def _fingerprint_secret(value: str) -> str:
    digest = hashlib.sha256(value.encode("utf-8")).hexdigest()
    return digest[:12]


def _last4(value: str) -> str:
    if not value:
        return ""
    return value[-4:] if len(value) >= 4 else value


@router.post("/upsert")
async def upsert_workspace_secrets(
    payload: WorkspaceSecretUpsertRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> dict:
    """Upsert secrets for a workspace.

    SEC-005: Authorization must be provided via `Authorization: Bearer <jwt>`.
    """

    if not current_user.is_super_admin:
        membership = await WorkspaceMember.fetch_member(
            db, current_user.id, payload.workspace_id
        )
        if not membership or membership.role not in ADMIN_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN, detail="Admin required"
            )

    for item in payload.secrets:
        # CRON_SECRET is global-service infrastructure: only super_admin can set it.
        if item.secret_key == "CRON_SECRET" and not current_user.is_super_admin:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only super_admin can update CRON_SECRET",
            )
        existing = await db.execute(
            select(WorkspaceSecret).where(
                WorkspaceSecret.workspace_id == payload.workspace_id,
                WorkspaceSecret.secret_key == item.secret_key,
            )
        )
        secrets = existing.scalars().all()
        if secrets:
            for secret in secrets:
                secret.secret_value = item.value
                secret.updated_at = datetime.now(timezone.utc)
        else:
            db.add(
                WorkspaceSecret(
                    workspace_id=payload.workspace_id,
                    secret_key=item.secret_key,
                    secret_value=item.value,
                    updated_at=datetime.now(timezone.utc),
                )
            )

    await db.commit()

    # Auto-register push webhooks when a Git token is saved/updated
    git_token_keys = {"GITLAB_TOKEN", "GITLAB_KEY", "GITHUB_TOKEN", "GITHUB_KEY"}
    if any(item.secret_key in git_token_keys for item in payload.secrets):
        from app.services.git_webhook_setup import setup_webhooks_for_workspace
        asyncio.create_task(setup_webhooks_for_workspace(str(payload.workspace_id)))

    return {"status": "ok"}


@router.post("/value", response_model=WorkspaceSecretLookupResponse)
async def get_workspace_secret_value(
    payload: WorkspaceSecretLookupRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> WorkspaceSecretLookupResponse:
    """Lookup a secret value.

    NOTE: This endpoint is sensitive (returns raw secret values), so it is protected
    by Authorization + workspace membership.
    """

    if not current_user.is_super_admin:
        membership = await WorkspaceMember.fetch_member(
            db, current_user.id, payload.workspace_id
        )
        if not membership or membership.role not in ADMIN_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Admin required",
            )

    result = await db.execute(
        select(WorkspaceSecret).where(
            WorkspaceSecret.workspace_id == payload.workspace_id,
            WorkspaceSecret.secret_key == payload.secret_key,
        )
    )
    secret = result.scalars().first()
    if not secret:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Secret not found")

    return WorkspaceSecretLookupResponse(secret_key=secret.secret_key, value=secret.secret_value)


@router.post("/diagnose", response_model=WorkspaceSecretDiagnoseResponse)
async def diagnose_workspace_secret(
    payload: WorkspaceSecretDiagnoseRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> WorkspaceSecretDiagnoseResponse:
    if not current_user.is_super_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Super admin required"
        )

    result = await db.execute(
        select(WorkspaceSecret)
        .where(
            WorkspaceSecret.workspace_id == payload.workspace_id,
            WorkspaceSecret.secret_key == payload.secret_key,
        )
        .order_by(WorkspaceSecret.updated_at.desc(), WorkspaceSecret.created_at.desc())
    )
    secret = result.scalars().first()

    source = "missing"
    value: str | None = None
    updated_at: datetime | None = None

    if secret:
        source = "workspace_secret"
        value = secret.secret_value
        updated_at = secret.updated_at
    else:
        env_value = os.getenv(payload.secret_key, "")
        if env_value:
            source = "env"
            value = env_value

    fingerprint = _fingerprint_secret(value) if value else None
    last4 = _last4(value) if value else None

    probe_status: int | None = None
    probe_error: str | None = None
    if payload.probe and payload.secret_key == "OPENAI_KEY" and value:
        try:
            import httpx

            async with httpx.AsyncClient(timeout=20.0) as client:
                response = await client.get(
                    "https://api.openai.com/v1/models",
                    headers={
                        "Authorization": f"Bearer {value}",
                    },
                )
            probe_status = response.status_code
            if response.status_code >= 400:
                probe_error = response.text[:200]
        except Exception as exc:
            probe_error = str(exc)[:200]

    return WorkspaceSecretDiagnoseResponse(
        secret_key=payload.secret_key,
        source=source,
        fingerprint=fingerprint,
        last4=last4,
        updated_at=updated_at,
        probe_status=probe_status,
        probe_error=probe_error,
    )


@router.get("")
async def list_workspace_secrets(
    workspace_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> list[dict]:
    if not current_user.is_super_admin:
        membership = await WorkspaceMember.fetch_member(db, current_user.id, workspace_id)
        if not membership or membership.role not in ADMIN_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN, detail="Admin required"
            )

    result = await db.execute(
        select(WorkspaceSecret).where(WorkspaceSecret.workspace_id == workspace_id)
    )
    return [_serialize_secret(secret) for secret in result.scalars().all()]


@router.delete("/{secret_id}")
async def delete_workspace_secret(
    secret_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> dict:
    try:
        secret_uuid = uuid.UUID(secret_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid secret ID") from exc

    secret = await db.get(WorkspaceSecret, secret_uuid)
    if not secret:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Secret not found")

    if not current_user.is_super_admin:
        membership = await WorkspaceMember.fetch_member(
            db, current_user.id, str(secret.workspace_id)
        )
        if not membership or membership.role not in ADMIN_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN, detail="Admin required"
            )

    await db.delete(secret)
    await db.commit()
    return {"status": "deleted"}
