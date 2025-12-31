from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, get_current_user
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.user_role import UserRole
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.git_providers import (
    CommitsRequest,
    FileRequest,
    FileResponse,
    ReposRequest,
    ReposResponse,
)
from app.services.git_providers import GitProviderService

router = APIRouter(prefix="/git-providers", tags=["git-providers"])

ADMIN_ROLES = {"workspace_admin", "admin"}


@router.post("/repos", response_model=ReposResponse)
async def list_repos(
    payload: ReposRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> ReposResponse:
    """List repositories visible for the workspace.

    SEC-005: Authorization must be provided via `Authorization: Bearer <jwt>`.
    """

    membership = await WorkspaceMember.fetch_member(db, current_user.id, str(payload.workspace_uuid))
    if not membership:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")

    service = GitProviderService(db)
    repos = await service.list_repos(str(payload.workspace_uuid))
    return ReposResponse(repos=repos)


@router.post("/commits")
async def list_commits(
    payload: CommitsRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> dict:
    """List commits for a repository/branch.

    SEC-005: Authorization must be provided via `Authorization: Bearer <jwt>`.
    """

    membership = await WorkspaceMember.fetch_member(db, current_user.id, str(payload.workspace_uuid))
    if not membership:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")

    service = GitProviderService(db)
    commits = await service.list_commits(
        str(payload.workspace_uuid),
        payload.repo_name,
        payload.branch_name,
    )
    return {"commits": commits}


@router.post("/file", response_model=FileResponse)
async def get_commit_files(
    payload: FileRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> FileResponse:
    """Get commit file contents/diffs.

    SEC-005: Authorization must be provided via `Authorization: Bearer <jwt>`.
    """

    role = await UserRole.fetch_primary_role(db, current_user.id)
    if role != "super_admin":
        membership = await WorkspaceMember.fetch_member(
            db, current_user.id, str(payload.workspace_uuid)
        )
        if not membership:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")

    service = GitProviderService(db)
    trusted_exts = [
        {"extension_name": ext.extension_name, "file_limit": ext.file_limit}
        for ext in payload.trusted_extensions
    ]
    content = await service.get_commit_files(
        str(payload.workspace_uuid),
        payload.commit_id,
        trusted_exts,
    )
    return FileResponse(commit_info=content)
