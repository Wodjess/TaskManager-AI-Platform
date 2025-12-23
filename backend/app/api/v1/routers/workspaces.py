from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_current_user, get_db
from app.db.models.enums import AppRole
from app.db.models.invitation import Invitation
from app.db.models.profile import Profile
from app.db.models.user_role import UserRole
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.workspace import InvitationCreateRequest, InvitationResponse, WorkspaceCreateRequest, WorkspaceResponse

router = APIRouter(prefix="/workspaces", tags=["workspaces"])


async def _is_super_admin(db: AsyncSession, user_id: str) -> bool:
    result = await db.execute(
        select(UserRole).where(UserRole.user_id == user_id, UserRole.role == AppRole.super_admin)
    )
    return result.scalar_one_or_none() is not None


async def _get_workspace_role(db: AsyncSession, user_id: str, workspace_id: str) -> Optional[AppRole]:
    result = await db.execute(
        select(WorkspaceMember.role)
        .where(WorkspaceMember.user_id == user_id, WorkspaceMember.workspace_id == workspace_id)
    )
    return result.scalar_one_or_none()


@router.post("", response_model=WorkspaceResponse)
async def create_workspace(
    payload: WorkspaceCreateRequest,
    current_user: Profile = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> WorkspaceResponse:
    if not await _is_super_admin(db, str(current_user.user_id)):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Super admin required")
    workspace = Workspace(
        name=payload.name,
        description=payload.description,
        created_by=current_user.user_id,
    )
    db.add(workspace)
    await db.flush()
    db.add(
        WorkspaceMember(
            workspace_id=workspace.id,
            user_id=current_user.user_id,
            role=AppRole.workspace_admin,
        )
    )
    await db.commit()
    return workspace


@router.post("/{workspace_id}/invitations", response_model=InvitationResponse)
async def create_invitation(
    workspace_id: str,
    payload: InvitationCreateRequest,
    current_user: Profile = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> InvitationResponse:
    is_super_admin = await _is_super_admin(db, str(current_user.user_id))
    workspace_role = await _get_workspace_role(db, str(current_user.user_id), workspace_id)
    if not is_super_admin and workspace_role not in {AppRole.workspace_admin, AppRole.admin}:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin role required")
    if not is_super_admin and payload.role != AppRole.user:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only super admin can invite admins")
    if is_super_admin and payload.role == AppRole.super_admin:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cannot invite super admin")

    invitation = Invitation(
        email=payload.email,
        workspace_id=workspace_id,
        role=payload.role,
        invited_by=current_user.user_id,
        expires_at=datetime.now(timezone.utc) + timedelta(days=30),
    )
    db.add(invitation)
    await db.commit()
    await db.refresh(invitation)
    return invitation
