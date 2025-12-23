from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.user_role import UserRole
from app.db.models.workspace import Workspace
from app.db.models.workspace_secret import WorkspaceSecret
from app.schemas.workspace_secret import (
    WorkspaceSecretLookupRequest,
    WorkspaceSecretLookupResponse,
    WorkspaceSecretUpsertRequest,
)

router = APIRouter(prefix="/workspace-secrets", tags=["workspace-secrets"])

LOCALHOSTS = {"127.0.0.1", "::1", "localhost"}


async def _get_user_from_token(db: AsyncSession, token: str) -> AuthCredentials:
    try:
        payload = decode_token(token)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token"
        ) from exc
    if payload.get("type") != "access":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token type"
        )
    user_id = payload.get("sub")
    if not user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token subject"
        )
    user = await db.get(AuthCredentials, user_id)
    if not user or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="User inactive"
        )
    return user


def _ensure_local_request(request: Request) -> None:
    host = request.client.host if request.client else None
    if host not in LOCALHOSTS:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Localhost access only"
        )


@router.post("")
async def upsert_workspace_secrets(
    payload: WorkspaceSecretUpsertRequest,
    db: AsyncSession = Depends(get_db),
) -> dict:
    current_user = await _get_user_from_token(db, payload.access_token)
    role = await UserRole.fetch_primary_role(db, current_user.id)
    if role != "super_admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Super admin required"
        )

    workspace = await db.get(Workspace, payload.workspace_id)
    if not workspace:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found"
        )

    now = datetime.now(timezone.utc)
    for secret in payload.secrets:
        result = await db.execute(
            select(WorkspaceSecret).where(
                WorkspaceSecret.workspace_id == payload.workspace_id,
                WorkspaceSecret.secret_key == secret.secret_key,
            )
        )
        existing = result.scalars().first()
        if existing:
            existing.secret_value = secret.value
            existing.updated_at = now
        else:
            db.add(
                WorkspaceSecret(
                    workspace_id=payload.workspace_id,
                    secret_key=secret.secret_key,
                    secret_value=secret.value,
                    created_at=now,
                    updated_at=now,
                )
            )

    await db.commit()
    return {"message": "Task Complete"}


@router.post("/value", response_model=WorkspaceSecretLookupResponse)
async def get_workspace_secret_value(
    payload: WorkspaceSecretLookupRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> WorkspaceSecretLookupResponse:
    _ensure_local_request(request)

    workspace = await db.get(Workspace, payload.workspace_id)
    if not workspace:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found"
        )

    result = await db.execute(
        select(WorkspaceSecret).where(
            WorkspaceSecret.workspace_id == payload.workspace_id,
            WorkspaceSecret.secret_key == payload.secret_key,
        )
    )
    secret = result.scalars().first()
    if not secret:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Secret not found"
        )

    return WorkspaceSecretLookupResponse(
        secret_key=secret.secret_key,
        value=secret.secret_value,
    )
