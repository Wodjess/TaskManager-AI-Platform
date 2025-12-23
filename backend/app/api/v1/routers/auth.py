from datetime import datetime, timedelta, timezone
import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_current_user
from app.core.security import create_access_token, create_refresh_token, get_password_hash, verify_password
from app.db.models.models import AppRole, AuthUser, Invitation, Profile, UserRole, Workspace, WorkspaceMember
from app.db.session import get_db
from app.schemas.auth import (
    InvitationCreateRequest,
    InvitationResponse,
    LoginRequest,
    RegisterRequest,
    TokenPair,
    WorkspaceCreateRequest,
    WorkspaceResponse,
)

router = APIRouter(prefix="/auth", tags=["auth"])


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


async def _get_user_roles(db: AsyncSession, user_id: uuid.UUID) -> list[UserRole]:
    result = await db.execute(select(UserRole).where(UserRole.user_id == user_id))
    return list(result.scalars())


def _is_super_admin(roles: list[UserRole]) -> bool:
    return any(role.role == AppRole.super_admin for role in roles)


def _has_workspace_admin_role(roles: list[UserRole], workspace_id: uuid.UUID) -> bool:
    return any(
        role.workspace_id == workspace_id
        and role.role in {AppRole.admin, AppRole.workspace_admin}
        for role in roles
    )


@router.post("/register", response_model=TokenPair)
async def register_user(payload: RegisterRequest, db: AsyncSession = Depends(get_db)) -> TokenPair:
    invitation_result = await db.execute(select(Invitation).where(Invitation.id == payload.invitation_id))
    invitation = invitation_result.scalar_one_or_none()
    if not invitation:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Invitation not found")

    if invitation.used_at is not None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invitation already used")

    if invitation.email.lower() != payload.email.lower():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invitation email mismatch")

    if invitation.expires_at and invitation.expires_at < _utcnow():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invitation expired")

    existing_user = await db.execute(select(AuthUser).where(AuthUser.email == payload.email))
    if existing_user.scalar_one_or_none():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="User already exists")

    password_hash = get_password_hash(payload.password)
    user = AuthUser(id=uuid.uuid4(), email=payload.email, encrypted_password=password_hash)
    db.add(user)

    profile = Profile(user_id=user.id, full_name=payload.full_name, username=payload.username)
    db.add(profile)

    workspace_member = WorkspaceMember(
        workspace_id=invitation.workspace_id,
        user_id=user.id,
        role=invitation.role,
    )
    db.add(workspace_member)

    user_role = UserRole(user_id=user.id, role=invitation.role, workspace_id=invitation.workspace_id)
    db.add(user_role)

    invitation.used_at = _utcnow()
    await db.commit()

    return TokenPair(
        access_token=create_access_token(str(user.id)),
        refresh_token=create_refresh_token(str(user.id)),
    )


@router.post("/login", response_model=TokenPair)
async def login_user(payload: LoginRequest, db: AsyncSession = Depends(get_db)) -> TokenPair:
    result = await db.execute(select(AuthUser).where(AuthUser.email == payload.email))
    user = result.scalar_one_or_none()
    if not user or not verify_password(payload.password, user.encrypted_password):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid credentials")

    return TokenPair(
        access_token=create_access_token(str(user.id)),
        refresh_token=create_refresh_token(str(user.id)),
    )


@router.post("/refresh", response_model=TokenPair)
async def refresh_token(payload: dict[str, str]) -> TokenPair:
    refresh_token = payload.get("refresh_token")
    if not refresh_token:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Refresh token required")

    from app.core.security import decode_token

    try:
        decoded = decode_token(refresh_token)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=str(exc)) from exc

    if decoded.get("type") != "refresh":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid refresh token")

    user_id = decoded.get("sub")
    return TokenPair(
        access_token=create_access_token(user_id),
        refresh_token=create_refresh_token(user_id),
    )


@router.post("/logout")
async def logout_user() -> dict[str, str]:
    return {"status": "ok"}


@router.post("/workspaces", response_model=WorkspaceResponse)
async def create_workspace(
    payload: WorkspaceCreateRequest,
    current_user: AuthUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> WorkspaceResponse:
    roles = await _get_user_roles(db, current_user.id)
    if not _is_super_admin(roles):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only super admins can create workspaces")

    workspace = Workspace(
        name=payload.name,
        description=payload.description,
        created_by=current_user.id,
    )
    db.add(workspace)
    await db.flush()

    db.add(WorkspaceMember(workspace_id=workspace.id, user_id=current_user.id, role=AppRole.workspace_admin))
    db.add(UserRole(user_id=current_user.id, role=AppRole.workspace_admin, workspace_id=workspace.id))

    await db.commit()
    await db.refresh(workspace)

    return WorkspaceResponse(
        id=workspace.id,
        name=workspace.name,
        description=workspace.description,
        created_by=workspace.created_by,
        created_at=workspace.created_at,
    )


@router.post("/invitations", response_model=InvitationResponse)
async def create_invitation(
    payload: InvitationCreateRequest,
    current_user: AuthUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> InvitationResponse:
    roles = await _get_user_roles(db, current_user.id)
    is_super_admin = _is_super_admin(roles)

    if payload.role in {AppRole.admin, AppRole.workspace_admin} and not is_super_admin:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only super admins can invite admins")

    if payload.role == AppRole.user and not (is_super_admin or _has_workspace_admin_role(roles, payload.workspace_id)):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Insufficient permissions")

    workspace_result = await db.execute(select(Workspace).where(Workspace.id == payload.workspace_id))
    workspace = workspace_result.scalar_one_or_none()
    if not workspace:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found")

    invitation = Invitation(
        email=payload.email,
        workspace_id=payload.workspace_id,
        role=payload.role,
        invited_by=current_user.id,
        expires_at=_utcnow() + timedelta(days=30),
    )
    db.add(invitation)
    await db.commit()
    await db.refresh(invitation)

    return InvitationResponse(
        id=invitation.id,
        email=invitation.email,
        workspace_id=invitation.workspace_id,
        role=invitation.role,
        invited_by=invitation.invited_by,
        created_at=invitation.created_at,
        expires_at=invitation.expires_at,
    )
