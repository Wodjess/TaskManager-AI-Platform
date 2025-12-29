from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.user_role import UserRole
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.edge_git import (
    EdgeBranchesResponse,
    EdgeCommitFilesRequest,
    EdgeCommitFilesResponse,
    EdgeCommitsRequest,
    EdgeCommitsResponse,
    EdgeRepoRequest,
    EdgeReposResponse,
    EdgeWorkspaceRequest,
)
from app.services.git_providers import GitProviderService

router = APIRouter(prefix="/edge", tags=["edge-git"])

TRUSTED_EXTENSIONS = [".py", ".js", ".jsx", ".bsl", ".cs", ".sh"]
TRUSTED_FILE_LIMIT = 50000


async def _get_user_and_payload(
    db: AsyncSession, token: str
) -> tuple[AuthCredentials, dict]:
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
    return user, payload


async def _resolve_workspace_id(
    db: AsyncSession, request: Request, workspace_id: str | None
) -> tuple[AuthCredentials, str]:
    auth_header = request.headers.get("Authorization") or ""
    if not auth_header.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized"
        )
    token = auth_header.removeprefix("Bearer ").strip()
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized"
        )
    user, payload = await _get_user_and_payload(db, token)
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
    role = await UserRole.fetch_primary_role(db, user.id)
    if role != "super_admin":
        membership = await WorkspaceMember.fetch_member(
            db, user.id, str(resolved_workspace_id)
        )
        if not membership:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="User is not part of the workspace",
            )
    return user, str(resolved_workspace_id)


@router.post("/get-gitlab-repos", response_model=EdgeReposResponse)
async def get_gitlab_repos(
    payload: EdgeWorkspaceRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeReposResponse:
    _, workspace_id = await _resolve_workspace_id(db, request, payload.workspace_id)
    service = GitProviderService(db)
    provider, repos = await service.list_repos_edge(workspace_id)
    return EdgeReposResponse(repos=repos, provider=provider)


@router.post("/get-gitlab-branches", response_model=EdgeBranchesResponse)
async def get_gitlab_branches(
    payload: EdgeRepoRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeBranchesResponse:
    _, workspace_id = await _resolve_workspace_id(db, request, payload.workspace_id)
    service = GitProviderService(db)
    provider, branches = await service.list_branches_edge(workspace_id, payload.repo)
    return EdgeBranchesResponse(branches=branches, provider=provider)


@router.post("/get-github-branches")
async def get_github_branches(
    payload: EdgeRepoRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> dict:
    _, workspace_id = await _resolve_workspace_id(db, request, payload.workspace_id)
    service = GitProviderService(db)
    _, branches = await service.list_branches_edge(workspace_id, payload.repo)
    return {"branches": branches}


@router.post("/get-gitlab-commits", response_model=EdgeCommitsResponse)
async def get_gitlab_commits(
    payload: EdgeCommitsRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeCommitsResponse:
    _, workspace_id = await _resolve_workspace_id(db, request, payload.workspace_id)
    service = GitProviderService(db)
    provider, commits = await service.list_commits_edge(
        workspace_id,
        payload.repo,
        payload.branch or "main",
        payload.author,
    )
    return EdgeCommitsResponse(commits=commits, provider=provider)


@router.post("/get-github-commits")
async def get_github_commits(
    payload: EdgeCommitsRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> dict:
    _, workspace_id = await _resolve_workspace_id(db, request, payload.workspace_id)
    service = GitProviderService(db)
    _, commits = await service.list_commits_edge(
        workspace_id,
        payload.repo,
        payload.branch or "main",
        payload.author,
    )
    return {"commits": commits}


@router.post("/get-commit-files", response_model=EdgeCommitFilesResponse)
async def get_commit_files(
    payload: EdgeCommitFilesRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeCommitFilesResponse:
    _, workspace_id = await _resolve_workspace_id(db, request, payload.workspace_id)
    service = GitProviderService(db)
    trusted_extensions = [
        {"extension_name": ext, "file_limit": TRUSTED_FILE_LIMIT}
        for ext in TRUSTED_EXTENSIONS
    ]
    response = await service.get_commit_files_edge(
        workspace_id,
        payload.repo,
        payload.commit_sha,
        payload.branch,
        trusted_extensions,
    )
    return EdgeCommitFilesResponse(**response)
