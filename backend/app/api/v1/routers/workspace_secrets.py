from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, get_current_user
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.user_role import UserRole
from app.db.models.workspace_member import WorkspaceMember
from app.db.models.workspace_secret import WorkspaceSecret
from app.schemas.workspace_secret import (
    WorkspaceSecretLookupRequest,
    WorkspaceSecretLookupResponse,
    WorkspaceSecretUpsertRequest,
)

router = APIRouter(prefix="/workspace-secrets", tags=["workspace-secrets"])

ADMIN_ROLES = {"workspace_admin", "admin"}


def _serialize_secret(secret: WorkspaceSecret) -> dict:
    return {
        "id": str(secret.id),
        "workspace_id": str(secret.workspace_id),
        "secret_key": secret.secret_key,
        "created_at": secret.created_at,
    }


@router.post("/upsert")
async def upsert_workspace_secrets(
    payload: WorkspaceSecretUpsertRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> dict:
    """Upsert secrets for a workspace.

    SEC-005: Authorization must be provided via `Authorization: Bearer <jwt>`.
    """

    role = await UserRole.fetch_primary_role(db, current_user.id)
    if role != "super_admin":
        membership = await WorkspaceMember.fetch_member(
            db, current_user.id, payload.workspace_id
        )
        if not membership or membership.role not in ADMIN_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN, detail="Admin required"
            )

    for item in payload.secrets:
        # CRON_SECRET is global-service infrastructure: only super_admin can set it.
        if item.secret_key == "CRON_SECRET" and role != "super_admin":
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
        secret = existing.scalars().first()
        if secret:
            secret.secret_value = item.value
        else:
            db.add(
                WorkspaceSecret(
                    workspace_id=payload.workspace_id,
                    secret_key=item.secret_key,
                    secret_value=item.value,
                )
            )

    await db.commit()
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

    role = await UserRole.fetch_primary_role(db, current_user.id)
    if role != "super_admin":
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


@router.get("")
async def list_workspace_secrets(
    workspace_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> list[dict]:
    role = await UserRole.fetch_primary_role(db, current_user.id)
    if role != "super_admin":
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
    role = await UserRole.fetch_primary_role(db, current_user.id)
    try:
        secret_uuid = uuid.UUID(secret_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid secret ID") from exc

    secret = await db.get(WorkspaceSecret, secret_uuid)
    if not secret:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Secret not found")

    if role != "super_admin":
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
