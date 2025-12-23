from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.deps import get_current_user, get_db
from app.core.security import (
    create_access_token,
    create_refresh_token,
    decode_token,
    get_password_hash,
    hash_token,
    verify_password,
)
from app.db.models.enums import AppRole
from app.db.models.invitation import Invitation
from app.db.models.profile import Profile
from app.db.models.user_role import UserRole
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.auth import (
    BootstrapSuperAdminRequest,
    LoginRequest,
    RefreshRequest,
    RegisterRequest,
    TokenResponse,
)

router = APIRouter(prefix="/auth", tags=["auth"])


async def _get_profile_by_email(db: AsyncSession, email: str) -> Optional[Profile]:
    result = await db.execute(select(Profile).where(Profile.email == email))
    return result.scalar_one_or_none()


@router.post("/login", response_model=TokenResponse)
async def login(payload: LoginRequest, db: AsyncSession = Depends(get_db)) -> TokenResponse:
    user = await _get_profile_by_email(db, payload.email)
    if not user or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid credentials")
    access_token = create_access_token(str(user.user_id))
    refresh_token = create_refresh_token(str(user.user_id))
    user.refresh_token_hash = hash_token(refresh_token)
    await db.commit()
    return TokenResponse(access_token=access_token, refresh_token=refresh_token)


@router.post("/register", response_model=TokenResponse)
async def register(payload: RegisterRequest, db: AsyncSession = Depends(get_db)) -> TokenResponse:
    existing_user = await _get_profile_by_email(db, payload.email)
    if existing_user:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="User already exists")
    invitation_result = await db.execute(select(Invitation).where(Invitation.id == payload.invitation_id))
    invitation = invitation_result.scalar_one_or_none()
    if not invitation:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Invitation not found")
    if invitation.used_at is not None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invitation already used")
    if invitation.expires_at and invitation.expires_at < datetime.now(timezone.utc):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invitation expired")
    if invitation.email.lower() != payload.email.lower():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invitation email mismatch")

    user = Profile(
        email=payload.email,
        password_hash=get_password_hash(payload.password),
        full_name=payload.full_name,
        username=payload.username,
    )
    db.add(user)
    await db.flush()

    user_role = UserRole(user_id=user.user_id, role=invitation.role, workspace_id=invitation.workspace_id)
    db.add(user_role)

    workspace_member = WorkspaceMember(
        workspace_id=invitation.workspace_id,
        user_id=user.user_id,
        role=invitation.role,
    )
    db.add(workspace_member)

    invitation.used_at = datetime.now(timezone.utc)
    await db.commit()

    access_token = create_access_token(str(user.user_id))
    refresh_token = create_refresh_token(str(user.user_id))
    user.refresh_token_hash = hash_token(refresh_token)
    await db.commit()
    return TokenResponse(access_token=access_token, refresh_token=refresh_token)


@router.post("/refresh", response_model=TokenResponse)
async def refresh(payload: RefreshRequest, db: AsyncSession = Depends(get_db)) -> TokenResponse:
    try:
        token_payload = decode_token(payload.refresh_token)
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid refresh token") from exc
    user_id = token_payload.get("sub")
    if not user_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid refresh token")
    result = await db.execute(select(Profile).where(Profile.user_id == user_id))
    user = result.scalar_one_or_none()
    if not user or not user.refresh_token_hash:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Refresh token revoked")
    if user.refresh_token_hash != hash_token(payload.refresh_token):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Refresh token mismatch")
    access_token = create_access_token(str(user.user_id))
    refresh_token = create_refresh_token(str(user.user_id))
    user.refresh_token_hash = hash_token(refresh_token)
    await db.commit()
    return TokenResponse(access_token=access_token, refresh_token=refresh_token)


@router.post("/logout")
async def logout(
    current_user: Profile = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict:
    await db.execute(
        update(Profile)
        .where(Profile.user_id == current_user.user_id)
        .values(refresh_token_hash=None)
    )
    await db.commit()
    return {"status": "ok"}


@router.post("/bootstrap-superadmin", response_model=TokenResponse)
async def bootstrap_superadmin(
    payload: BootstrapSuperAdminRequest,
    db: AsyncSession = Depends(get_db),
) -> TokenResponse:
    if settings.superadmin_bootstrap_key and payload.bootstrap_key != settings.superadmin_bootstrap_key:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid bootstrap key")
    existing_admin = await db.execute(select(UserRole).where(UserRole.role == AppRole.super_admin))
    if existing_admin.scalar_one_or_none():
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Super admin already exists")
    existing_user = await _get_profile_by_email(db, payload.email)
    if existing_user:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="User already exists")

    user = Profile(
        email=payload.email,
        password_hash=get_password_hash(payload.password),
        full_name=payload.full_name,
        username=payload.username,
    )
    db.add(user)
    await db.flush()

    db.add(UserRole(user_id=user.user_id, role=AppRole.super_admin, workspace_id=None))
    await db.commit()

    access_token = create_access_token(str(user.user_id))
    refresh_token = create_refresh_token(str(user.user_id))
    user.refresh_token_hash = hash_token(refresh_token)
    await db.commit()
    return TokenResponse(access_token=access_token, refresh_token=refresh_token)
