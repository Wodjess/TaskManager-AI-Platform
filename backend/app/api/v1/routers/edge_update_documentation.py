from __future__ import annotations

import asyncio
import uuid
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, _get_cron_secret_value
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.documentation_queue import DocumentationQueue
from app.db.models.documentation_update import DocumentationUpdate
from app.db.models.user_role import UserRole
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.edge_update_documentation import (
    EdgeUpdateDocumentationRequest,
    EdgeUpdateDocumentationResponse,
)
from app.services.git_providers import GitProviderService

router = APIRouter(prefix="/edge", tags=["edge-documentation"])

ADMIN_ROLES = {"workspace_admin", "admin"}

SUPPORTED_EXTENSIONS = {".cs", ".py", ".js", ".sh"}
MAX_RETRIES = 3
RETRY_BASE_DELAY = 2


@dataclass(slots=True)
class ChangedFile:
    filename: str
    repo: str
    branch: str


async def _with_retry(func, *args, **kwargs):
    last_error: Exception | None = None
    for attempt in range(1, MAX_RETRIES + 1):
        try:
            return await func(*args, **kwargs)
        except Exception as exc:  # noqa: BLE001 - retry for transient git provider errors
            last_error = exc
            if attempt < MAX_RETRIES:
                await asyncio.sleep(RETRY_BASE_DELAY * attempt)
    if last_error:
        raise last_error
    raise RuntimeError("Retry failed")


def _parse_iso_date(value: str) -> date:
    try:
        return datetime.fromisoformat(value).date()
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid date format"
        ) from exc


def _resolve_days(value: int | None) -> int:
    if value in {1, 3, 7}:
        return value
    return 1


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


async def _resolve_workspace_access(
    db: AsyncSession, request: Request
) -> tuple[AuthCredentials | None, str]:
    auth_header = request.headers.get("Authorization") or ""
    workspace_id_header = request.headers.get("x-workspace-id")
    user: AuthCredentials | None = None
    payload: dict = {}

    if auth_header.startswith("Bearer "):
        token = auth_header.removeprefix("Bearer ").strip()
        if token:
            user, payload = await _get_user_and_payload(db, token)

    token_workspace_id = payload.get("workspace_id") if payload else None
    if token_workspace_id and workspace_id_header:
        if token_workspace_id != workspace_id_header:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Workspace mismatch",
            )

    resolved_workspace_id = token_workspace_id or workspace_id_header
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

    if user:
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


async def run_update_documentation(
    db: AsyncSession,
    workspace_id: str,
    days: int | None,
    target_date: str | None = None,
) -> EdgeUpdateDocumentationResponse:
    try:
        workspace_uuid = uuid.UUID(workspace_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid workspace ID",
        ) from exc

    days = _resolve_days(days)
    if target_date:
        resolved_date = _parse_iso_date(target_date)
    else:
        resolved_date = datetime.now(timezone.utc).date()

    since_date = resolved_date - timedelta(days=days - 1)
    since_datetime = datetime.combine(since_date, time.min, tzinfo=timezone.utc)
    since_iso = since_datetime.isoformat()

    job = DocumentationUpdate(
        run_date=datetime.now(timezone.utc),
        files_processed=0,
        files_success=0,
        files_error=0,
        status="scanning",
        details=[
            {
                "status": "scanning",
                "message": "Сканирование репозиториев...",
            }
        ],
        workspace_id=workspace_uuid,
    )
    db.add(job)
    await db.commit()
    await db.refresh(job)

    service = GitProviderService(db)
    changed_files: dict[tuple[str, str, str], ChangedFile] = {}

    try:
        _, repos = await _with_retry(service.list_repos_edge, workspace_id)

        for repo in repos:
            repo_name = repo.get("name") or repo.get("full_name") or ""
            if repo_name == "Documentation":
                continue
            repo_ref = repo.get("full_name") or repo_name
            if not repo_ref:
                continue

            _, branches = await _with_retry(
                service.list_branches_edge, workspace_id, repo_ref
            )
            for branch in branches:
                branch_name = branch.get("name") if isinstance(branch, dict) else None
                if not branch_name:
                    continue
                _, commits = await _with_retry(
                    service.list_commits_since_edge,
                    workspace_id,
                    repo_ref,
                    branch_name,
                    since_iso,
                )
                if not commits:
                    continue

                for commit in commits:
                    commit_sha = commit.get("sha") or ""
                    if not commit_sha:
                        continue
                    files = await _with_retry(
                        service.list_commit_files_basic,
                        workspace_id,
                        repo_ref,
                        commit_sha,
                    )
                    for file_info in files:
                        filename = file_info.get("filename") or ""
                        if not filename:
                            continue
                        extension = (
                            filename[filename.rfind(".") :].lower()
                            if "." in filename
                            else ""
                        )
                        if extension not in SUPPORTED_EXTENSIONS:
                            continue
                        if file_info.get("deleted"):
                            continue
                        key = (filename, repo_name or repo_ref, branch_name)
                        if key in changed_files:
                            continue
                        changed_files[key] = ChangedFile(
                            filename=filename,
                            repo=repo_name or repo_ref,
                            branch=branch_name,
                        )
                await asyncio.sleep(0.05)

        if not changed_files:
            job.status = "complete"
            job.details = [
                {
                    "status": "complete",
                    "message": (
                        "Не найдено изменённых файлов за выбранную дату"
                        if days == 1
                        else f"Не найдено изменённых файлов за последние {days} дней"
                    ),
                }
            ]
            await db.commit()
            return EdgeUpdateDocumentationResponse(jobId=str(job.id), filesFound=0)

        queue_items = [
            DocumentationQueue(
                job_id=job.id,
                file_path=file.filename,
                repo_name=file.repo,
                branch_name=file.branch,
                status="pending",
                workspace_id=workspace_uuid,
            )
            for file in changed_files.values()
        ]
        db.add_all(queue_items)

        job.status = "processing"
        job.files_processed = len(queue_items)
        job.total_files = len(queue_items)
        job.details = [
            {
                "status": "found",
                "message": (
                    f"Найдено {len(queue_items)} файлов за день. "
                    "Обработка начнётся автоматически каждые 2 минуты."
                    if days == 1
                    else f"Найдено {len(queue_items)} файлов за {days} дней. "
                    "Обработка начнётся автоматически каждые 2 минуты."
                ),
            }
        ]
        await db.commit()

        return EdgeUpdateDocumentationResponse(
            jobId=str(job.id),
            filesFound=len(queue_items),
            message=(
                f"Найдено {len(queue_items)} файлов. "
                "Обработка по очереди каждые 2 минуты."
            ),
        )
    except Exception as exc:  # noqa: BLE001 - keep parity with edge function
        job.status = "error"
        job.details = [{"status": "error", "error": str(exc)}]
        await db.commit()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=str(exc),
        ) from exc


@router.post(
    "/update-documentation",
    response_model=EdgeUpdateDocumentationResponse,
)
async def update_documentation(
    payload: EdgeUpdateDocumentationRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeUpdateDocumentationResponse:
    # Allow either:
    # - Cron call: x-cron-secret + x-workspace-id
    # - User call: Authorization: Bearer <jwt> (+ optional x-workspace-id)

    expected_secret = await _get_cron_secret_value(db)
    cron_secret = request.headers.get("x-cron-secret")
    cron_ok = bool(cron_secret and expected_secret and cron_secret == expected_secret)

    workspace_id: str | None = None
    if cron_ok:
        workspace_id = request.headers.get("x-workspace-id")
        if not workspace_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="x-workspace-id is required for cron calls",
            )
    else:
        user, workspace_id = await _resolve_workspace_access(db, request)
        if not user:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Unauthorized",
            )
        role = await UserRole.fetch_primary_role(db, user.id)
        if role != "super_admin":
            membership = await WorkspaceMember.fetch_member(db, user.id, workspace_id)
            if not membership or membership.role not in ADMIN_ROLES:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Workspace admin required",
                )

    return await run_update_documentation(
        db=db,
        workspace_id=workspace_id,
        days=payload.days,
        target_date=payload.date,
    )
