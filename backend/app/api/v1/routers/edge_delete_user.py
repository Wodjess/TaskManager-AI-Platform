from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, require_super_admin
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.invitation import Invitation
from app.db.models.profile import Profile
from app.db.models.user_role import UserRole
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.edge_delete_user import EdgeDeleteUserRequest, EdgeDeleteUserResponse

router = APIRouter(prefix="/edge", tags=["edge-admin"])


async def _resolve_workspace_id(
    db: AsyncSession, request: Request, workspace_id: str | None
) -> str:
    auth_header = request.headers.get("Authorization") or ""
    if not auth_header.startswith("Bearer "):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized")
    token = auth_header.removeprefix("Bearer ").strip()
    if not token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized")
    try:
        payload = decode_token(token)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token"
        ) from exc
    if payload.get("type") != "access":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token type")
    token_workspace_id = payload.get("workspace_id")
    if token_workspace_id and workspace_id and token_workspace_id != workspace_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Workspace mismatch",
        )
    resolved_workspace_id = token_workspace_id or workspace_id
    if not resolved_workspace_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Workspace ID is required",
        )
    workspace = await db.get(Workspace, resolved_workspace_id)
    if not workspace:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found"
        )
    return str(resolved_workspace_id)


@router.post(
    "/delete-user",
    response_model=EdgeDeleteUserResponse,
)
async def delete_user(
    payload: EdgeDeleteUserRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(require_super_admin),
) -> EdgeDeleteUserResponse:
    workspace_id = await _resolve_workspace_id(db, request, payload.workspace_id)
    requester_membership = await WorkspaceMember.fetch_member(
        db, current_user.id, workspace_id
    )
    if not requester_membership:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="User is not part of the workspace",
        )

    try:
        target_user_id = uuid.UUID(payload.user_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid user ID"
        ) from exc

    if target_user_id == current_user.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot delete yourself"
        )

    target_user = await db.get(AuthCredentials, target_user_id)
    if not target_user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="User not found"
        )

    target_membership = await WorkspaceMember.fetch_member(db, target_user.id, workspace_id)
    if not target_membership:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User is not part of the workspace",
        )

    target_user.is_active = False

    await db.execute(delete(WorkspaceMember).where(WorkspaceMember.user_id == target_user.id))
    await db.execute(delete(UserRole).where(UserRole.user_id == target_user.id))
    await db.execute(delete(Profile).where(Profile.user_id == target_user.id))
    await db.execute(delete(Invitation).where(Invitation.email == target_user.email))

    await db.commit()

    return EdgeDeleteUserResponse(
        message="User deleted successfully",
        deleted_user_id=str(target_user.id),
    )
