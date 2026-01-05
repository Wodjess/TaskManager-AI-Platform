from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, get_current_user
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.app_role import AppRole, parse_app_role, role_to_api
from app.db.models.invitation import Invitation
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.workspace import (
    WorkspaceInviteRequest,
    WorkspaceMemberResponse,
    WorkspaceResponse,
)

router = APIRouter(prefix="/workspaces", tags=["workspaces"])

ADMIN_ROLES = {AppRole.ADMIN}


@router.get("", response_model=list[WorkspaceResponse])
async def list_workspaces(
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> list[WorkspaceResponse]:
    result = await db.execute(
        select(Workspace)
        .join(WorkspaceMember, WorkspaceMember.workspace_id == Workspace.id)
        .where(WorkspaceMember.user_id == current_user.id)
    )
    workspaces = result.scalars().all()
    return [
        WorkspaceResponse(
            id=str(workspace.id),
            name=workspace.name,
            description=workspace.description,
            created_by=str(workspace.created_by),
            created_at=workspace.created_at,
            updated_at=workspace.updated_at,
            is_active=workspace.is_active,
        )
        for workspace in workspaces
    ]


@router.get("/{workspace_id}/members", response_model=list[WorkspaceMemberResponse])
async def list_members(
    workspace_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> list[WorkspaceMemberResponse]:
    if not current_user.is_super_admin:
        membership = await WorkspaceMember.fetch_member(db, current_user.id, workspace_id)
        if not membership or membership.role not in ADMIN_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN, detail="Admin required"
            )

    result = await db.execute(
        select(WorkspaceMember).where(WorkspaceMember.workspace_id == workspace_id)
    )
    members = result.scalars().all()
    return [
        WorkspaceMemberResponse(
            id=str(member.id),
            user_id=str(member.user_id),
            role=role_to_api(member.role),
            created_at=member.created_at,
        )
        for member in members
    ]


@router.post("/{workspace_id}/members/invite")
async def invite_member(
    workspace_id: str,
    payload: WorkspaceInviteRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> dict:
    membership = await WorkspaceMember.fetch_member(db, current_user.id, workspace_id)
    if not membership or membership.role not in ADMIN_ROLES:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin required")
    # Only "user" is allowed for a normal invite.
    try:
        invite_role = parse_app_role(payload.role)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid member role"
        ) from exc
    if invite_role != AppRole.USER:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid member role"
        )

    workspace = await db.get(Workspace, workspace_id)
    if not workspace:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found")

    existing_user = await db.execute(
        select(AuthCredentials).where(AuthCredentials.email == payload.email)
    )
    user = existing_user.scalars().first()
    if user:
        existing_membership = await db.execute(
            select(WorkspaceMember).where(WorkspaceMember.user_id == user.id)
        )
        if existing_membership.scalars().first():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="User already belongs to a workspace",
            )

    invitation = Invitation(
        email=payload.email,
        workspace_id=workspace.id,
        role=invite_role,
        invited_by=current_user.id,
        expires_at=datetime.now(timezone.utc) + timedelta(days=30),
    )
    db.add(invitation)
    await db.commit()
    return {"invitation_id": str(invitation.id)}


@router.patch("/{workspace_id}/members/{user_id}")
async def update_member_role(
    workspace_id: str,
    user_id: str,
    payload: dict,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> dict:
    if not current_user.is_super_admin:
        membership = await WorkspaceMember.fetch_member(db, current_user.id, workspace_id)
        if not membership or membership.role not in ADMIN_ROLES:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin required")

    new_role_value = payload.get("role")
    try:
        new_role = parse_app_role(new_role_value)
    except (AttributeError, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid role"
        ) from exc
    if new_role not in ADMIN_ROLES and new_role != AppRole.USER:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid role")

    member = await WorkspaceMember.fetch_member(db, user_id, workspace_id)
    if not member:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Member not found")

    member.role = new_role
    await db.commit()
    return {"status": "updated"}
