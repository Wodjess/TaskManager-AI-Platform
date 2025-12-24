from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.profile import Profile
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.git_providers import (
    CommitInfo,
    CommitsRequest,
    FileRequest,
    FileResponse,
    ReposRequest,
    ReposResponse,
)
from app.services.git_providers import GitProviderService

router = APIRouter(tags=["git-providers"])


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


async def _ensure_workspace_member(
    db: AsyncSession, user_id: str, workspace_id: str
) -> None:
    workspace = await db.get(Workspace, workspace_id)
    if not workspace:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found"
        )
    result = await db.execute(
        select(WorkspaceMember).where(
            WorkspaceMember.user_id == user_id,
            WorkspaceMember.workspace_id == workspace_id,
        )
    )
    membership = result.scalars().first()
    if not membership:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="User is not part of the workspace",
        )


@router.post("/repos", response_model=ReposResponse)
async def get_repos(
    payload: ReposRequest,
    db: AsyncSession = Depends(get_db),
) -> ReposResponse:
    user = await _get_user_from_token(db, payload.user_access_token)
    await _ensure_workspace_member(db, user.id, str(payload.workspace_uuid))

    service = GitProviderService(db)
    repos = await service.list_repos(str(payload.workspace_uuid))
    return ReposResponse(repos=repos)


@router.post("/commits", response_model=list[CommitInfo])
async def get_commits(
    payload: CommitsRequest,
    db: AsyncSession = Depends(get_db),
) -> list[CommitInfo]:
    user = await _get_user_from_token(db, payload.user_access_token)
    await _ensure_workspace_member(db, user.id, str(payload.workspace_uuid))

    result = await db.execute(
        select(Profile).where(Profile.user_id == user.id)
    )
    profile = result.scalars().first()
    if not profile or not profile.username:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="User profile not found"
        )

    service = GitProviderService(db)
    commits = await service.list_commits(
        str(payload.workspace_uuid),
        payload.repo_name,
        payload.branch_name,
        profile.username,
    )
    return [CommitInfo(**commit) for commit in commits]


@router.post("/file", response_model=FileResponse)
async def get_commit_files(
    payload: FileRequest,
    db: AsyncSession = Depends(get_db),
) -> FileResponse:
    workspace = await db.get(Workspace, payload.workspace_uuid)
    if not workspace:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found"
        )

    service = GitProviderService(db)
    commit_info = await service.get_commit_files(
        str(payload.workspace_uuid),
        payload.commit_id,
        [item.model_dump() for item in payload.trusted_extensions],
    )
    return FileResponse(commit_info=commit_info)
