from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote

import httpx
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.db.models.documentation_queue import DocumentationQueue
from app.db.models.documentation_update import DocumentationUpdate
from app.db.session import SessionLocal
from app.schemas.edge_full_project_documentation import (
    EdgeFullProjectDocumentationResponse,
)
from app.services.git_providers import (
    GITHUB_API_BASE,
    GitProviderConfig,
    GitProviderService,
)

router = APIRouter(prefix="/edge", tags=["edge-documentation"])
logger = logging.getLogger(__name__)

SUPPORTED_EXTENSIONS = {".cs", ".py", ".js", ".jsx", ".ts", ".tsx", ".sh"}
BATCH_SIZE = 100


@dataclass(frozen=True)
class FileEntry:
    repo_name: str
    branch_name: str
    file_path: str


def _is_supported_file(path: str) -> bool:
    if not any(path.endswith(ext) for ext in SUPPORTED_EXTENSIONS):
        return False
    return True


async def _fetch_repo_tree(
    provider: GitProviderConfig,
    repo: str,
    branch: str,
) -> list[dict[str, Any]]:
    timeout = httpx.Timeout(30.0)
    async with httpx.AsyncClient(timeout=timeout) as client:
        if provider.provider == "gitlab":
            if not provider.base_url:
                raise RuntimeError("GitLab base URL missing")
            url = f"{provider.base_url}/projects/{quote(repo, safe='')}/repository/tree"
            headers = {"PRIVATE-TOKEN": provider.token}
            params = {"ref": branch, "recursive": "true", "per_page": 1000}
            response = await client.get(url, headers=headers, params=params)
            if not response.is_success:
                logger.warning(
                    "GitLab tree fetch failed for %s (%s): %s",
                    repo,
                    branch,
                    response.status_code,
                )
                return []
            data = response.json()
            return data if isinstance(data, list) else []

        if provider.provider == "github":
            url = f"{GITHUB_API_BASE}/repos/{repo}/git/trees/{quote(branch, safe='')}"
            headers = {
                "Authorization": f"Bearer {provider.token}",
                "Accept": "application/vnd.github.v3+json",
            }
            response = await client.get(url, headers=headers, params={"recursive": 1})
            if not response.is_success:
                logger.warning(
                    "GitHub tree fetch failed for %s (%s): %s",
                    repo,
                    branch,
                    response.status_code,
                )
                return []
            payload = response.json()
            tree = payload.get("tree") if isinstance(payload, dict) else None
            return tree if isinstance(tree, list) else []

    return []


def _select_default_branch(branches: list[dict[str, Any]], default_branch: str) -> str:
    if default_branch:
        for branch in branches:
            if branch.get("name") == default_branch:
                return default_branch
    if branches:
        name = branches[0].get("name")
        if name:
            return name
    return "main"


async def _get_user_and_payload(
    db: AsyncSession, token: str
) -> tuple[AuthCredentials, dict]:
    try:
        payload = decode_token(token)
    except Exception as exc:  # noqa: BLE001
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


async def _resolve_workspace_access_strict(db: AsyncSession, request: Request) -> str:
    """Resolve workspace_id for user-initiated endpoints.

    Unlike some cron-compatible endpoints, this requires Authorization.
    """

    auth_header = request.headers.get("Authorization") or ""
    if not auth_header.startswith("Bearer "):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized")
    token = auth_header.removeprefix("Bearer ").strip()
    if not token:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized")

    user, payload = await _get_user_and_payload(db, token)
    token_workspace_id = payload.get("workspace_id")
    header_workspace_id = request.headers.get("x-workspace-id")
    if token_workspace_id and header_workspace_id and token_workspace_id != header_workspace_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Workspace mismatch")
    workspace_id = token_workspace_id or header_workspace_id
    if not workspace_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Workspace ID is required"
        )
    workspace = await db.get(Workspace, workspace_id)
    if not workspace:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found")

    if not user.is_super_admin:
        membership = await WorkspaceMember.fetch_member(db, user.id, workspace_id)
        if not membership:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="User is not part of the workspace",
            )
    return str(workspace_id)


async def _process_all_repositories(job_id: str, workspace_id: str) -> None:
    import asyncio
    print(f"[FULL-DOC] Starting background task for job {job_id}", flush=True)
    
    await asyncio.sleep(1)
    
    async with SessionLocal() as db:
        try:
            job_uuid = uuid.UUID(job_id)
        except ValueError:
            print(f"[FULL-DOC] Invalid job id: {job_id}", flush=True)
            return
        
        job = await db.get(DocumentationUpdate, job_uuid)
        if not job:
            print(f"[FULL-DOC] Job not found: {job_id}", flush=True)
            return

        print(f"[FULL-DOC] Job found, getting provider config", flush=True)
        service = GitProviderService(db)
        
        try:
            provider = await service.get_provider_config(workspace_id)
            print(f"[FULL-DOC] Got provider: {provider.provider}", flush=True)
            
            _, repos = await service.list_repos_edge(workspace_id)
            print(f"[FULL-DOC] Found {len(repos)} repositories", flush=True)

            all_files: list[FileEntry] = []

            for repo in repos:
                repo_name = repo.get("name") or repo.get("full_name") or ""
                repo_ref = repo.get("full_name") or repo.get("path_with_namespace") or repo.get("name") or ""
                if not repo_name or not repo_ref:
                    continue
                    
                print(f"[FULL-DOC] Processing repo: {repo_ref}", flush=True)
                
                try:
                    _, branches = await service.list_branches_edge(
                        workspace_id, repo_ref
                    )
                    branch_name = _select_default_branch(
                        branches, repo.get("default_branch") or ""
                    )
                    print(f"[FULL-DOC] Using branch: {branch_name} for {repo_ref}", flush=True)
                    
                    tree = await _fetch_repo_tree(provider, repo_ref, branch_name)
                    print(f"[FULL-DOC] Got {len(tree)} items in tree for {repo_ref}", flush=True)

                    for item in tree:
                        item_type = item.get("type")
                        if item_type != "blob":
                            continue
                        path = item.get("path")
                        if not path:
                            continue
                        if not _is_supported_file(path):
                            continue
                        all_files.append(
                            FileEntry(
                                repo_name=repo_ref,
                                branch_name=branch_name,
                                file_path=path,
                            )
                        )
                except Exception as repo_exc:
                    print(f"[FULL-DOC] Error processing repo {repo_ref}: {repo_exc}", flush=True)
                    continue

            print(f"[FULL-DOC] Total files found: {len(all_files)}", flush=True)

            # Переводим job в processing и фиксируем план работ.
            # Важно: сам скан репозиториев завершается быстро, а обработка очереди
            # (генерация .txt + индекс) запускается отдельной фоновой задачей.
            job.status = "processing"
            job.total_files = len(all_files)
            job.details = [
                {
                    "status": "found",
                    "message": f"Найдено {len(all_files)} файлов для обработки",
                },
                {
                    "status": "processing",
                    "message": "Очередь будет обработана автоматически в фоне.",
                },
            ]
            await db.commit()

            for idx in range(0, len(all_files), BATCH_SIZE):
                batch = all_files[idx : idx + BATCH_SIZE]
                entries = [
                    DocumentationQueue(
                        job_id=job.id,
                        repo_name=file.repo_name,
                        branch_name=file.branch_name,
                        file_path=file.file_path,
                        status="pending",
                        workspace_id=job.workspace_id,
                    )
                    for file in batch
                ]
                db.add_all(entries)
                await db.commit()
                print(
                    f"[FULL-DOC] Added batch {idx // BATCH_SIZE + 1}, {len(entries)} files",
                    flush=True,
                )

            print(
                f"[FULL-DOC] Queue filled for job {job_id}. Starting background processing...",
                flush=True,
            )

            # Запускаем обработку очереди (как в /edge/update-documentation)
            try:
                from app.api.v1.routers.edge_update_documentation import (
                    _process_queue_background,
                )

                workspace_uuid = uuid.UUID(workspace_id)
                asyncio.create_task(_process_queue_background(job.id, workspace_uuid))
            except Exception as bg_exc:  # noqa: BLE001
                print(
                    f"[FULL-DOC] Failed to start background processing for job {job_id}: {bg_exc}",
                    flush=True,
                )

        except Exception as exc:
            import traceback
            print(f"[FULL-DOC] Error in job {job_id}: {exc}", flush=True)
            print(f"[FULL-DOC] Traceback: {traceback.format_exc()}", flush=True)
            job.status = "error"
            job.details = [
                {
                    "status": "error",
                    "message": str(exc),
                }
            ]
            await db.commit()

    print(
        f"[FULL-DOC] Scan task finished for job {job_id} (processing continues in background)",
        flush=True,
    )


@router.post(
    "/full-project-documentation",
    response_model=EdgeFullProjectDocumentationResponse,
)
async def full_project_documentation(
    request: Request,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
) -> EdgeFullProjectDocumentationResponse:
    workspace_id = await _resolve_workspace_access_strict(db, request)
    try:
        workspace_uuid = uuid.UUID(workspace_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid workspace ID"
        ) from exc

    job = DocumentationUpdate(
        run_date=datetime.now(timezone.utc),
        files_processed=0,
        files_success=0,
        files_error=0,
        status="scanning",
        details=[
            {
                "status": "scanning",
                "message": "Сканирование всех репозиториев...",
            }
        ],
        workspace_id=workspace_uuid,
    )
    db.add(job)
    await db.commit()
    await db.refresh(job)

    background_tasks.add_task(
        _process_all_repositories, str(job.id), str(workspace_uuid)
    )

    return EdgeFullProjectDocumentationResponse(
        success=True,
        job_id=str(job.id),
        message=(
            "Полное сканирование проекта запущено. Это может занять несколько часов."
        ),
    )
