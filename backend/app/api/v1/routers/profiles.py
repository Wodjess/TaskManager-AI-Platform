from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, get_current_user
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.profile import Profile
from app.db.models.app_role import AppRole
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.profile import ProfileResponse, ProfileUpdateRequest

router = APIRouter(prefix="/profiles", tags=["profiles"])

ADMIN_ROLES = {AppRole.ADMIN}


def _to_response(profile: Profile) -> ProfileResponse:
    return ProfileResponse(
        id=str(profile.id),
        user_id=str(profile.user_id),
        username=profile.username,
        full_name=profile.full_name,
        created_at=profile.created_at,
        updated_at=profile.updated_at,
        salary=float(profile.salary),
        penalty_percentage=float(profile.penalty_percentage),
        bonus_percentage=float(profile.bonus_percentage),
        safety_score=float(profile.safety_score),
        safety_score_last_updated=profile.safety_score_last_updated,
        auto_time_enabled=profile.auto_time_enabled,
        gitlab_username=profile.gitlab_username,
        timezone=profile.timezone,
        job_title=profile.job_title,
    )


@router.get("/me", response_model=ProfileResponse)
async def get_my_profile(
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> ProfileResponse:
    result = await db.execute(select(Profile).where(Profile.user_id == current_user.id))
    profile = result.scalars().first()
    if not profile:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Profile not found")
    return _to_response(profile)


@router.patch("/me", response_model=ProfileResponse)
async def update_my_profile(
    payload: ProfileUpdateRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> ProfileResponse:
    if not current_user.is_super_admin:
        workspace_id = await WorkspaceMember.fetch_primary_workspace(db, current_user.id)
        if not workspace_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN, detail="Admin required"
            )
        membership = await WorkspaceMember.fetch_member(db, current_user.id, workspace_id)
        if not membership or membership.role not in ADMIN_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN, detail="Admin required"
            )

    result = await db.execute(select(Profile).where(Profile.user_id == current_user.id))
    profile = result.scalars().first()
    if not profile:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Profile not found")

    data = payload.model_dump(exclude_unset=True)
    for key, value in data.items():
        setattr(profile, key, value)

    await db.commit()
    await db.refresh(profile)
    return _to_response(profile)


@router.get("/workspace/{workspace_id}", response_model=list[ProfileResponse])
async def list_workspace_profiles(
    workspace_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> list[ProfileResponse]:
    if not current_user.is_super_admin:
        membership = await WorkspaceMember.fetch_member(db, current_user.id, workspace_id)
        if not membership or membership.role not in ADMIN_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN, detail="Admin required"
            )

    result = await db.execute(
        select(Profile)
        .join(WorkspaceMember, WorkspaceMember.user_id == Profile.user_id)
        .where(WorkspaceMember.workspace_id == workspace_id)
    )
    profiles = result.scalars().all()
    return [_to_response(profile) for profile in profiles]


@router.patch("/{user_id}", response_model=ProfileResponse)
async def update_profile_by_admin(
    user_id: str,
    payload: ProfileUpdateRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> ProfileResponse:
    if not current_user.is_super_admin:
        workspace_id = await WorkspaceMember.fetch_primary_workspace(db, current_user.id)
        if not workspace_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN, detail="Admin required"
            )
        membership = await WorkspaceMember.fetch_member(db, current_user.id, workspace_id)
        if not membership or membership.role not in ADMIN_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN, detail="Admin required"
            )

        target_membership = await WorkspaceMember.fetch_member(
            db, user_id, str(membership.workspace_id)
        )
        if not target_membership:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN, detail="User not in workspace"
            )

    result = await db.execute(select(Profile).where(Profile.user_id == user_id))
    profile = result.scalars().first()
    if not profile:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Profile not found")

    data = payload.model_dump(exclude_unset=True)
    for key, value in data.items():
        setattr(profile, key, value)

    await db.commit()
    await db.refresh(profile)
    return _to_response(profile)
