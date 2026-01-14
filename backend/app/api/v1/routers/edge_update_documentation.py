from __future__ import annotations

import asyncio
import uuid
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, _get_cron_secret_value
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.documentation_queue import DocumentationQueue
from app.db.models.documentation_update import DocumentationUpdate
from app.db.models.workspace import Workspace
from app.db.models.app_role import AppRole
from app.db.models.workspace_member import WorkspaceMember
from app.db.session import SessionLocal
from app.schemas.edge_update_documentation import (
    EdgeUpdateDocumentationRequest,
    EdgeUpdateDocumentationResponse,
)
from app.services.git_providers import GitProviderService, GitProviderConfig
from app.services.ai_client import AIClient
from app.api.v1.routers.edge_process_documentation_queue import (
    _generate_documentation,
    _write_to_documentation_repo,
    _update_job_progress,
    _finalize_completed_jobs,
)

router = APIRouter(prefix="/edge", tags=["edge-documentation"])

ADMIN_ROLES = {AppRole.ADMIN}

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
        if not user.is_super_admin:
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
                        key = (filename, repo_ref, branch_name)
                        if key in changed_files:
                            continue
                        changed_files[key] = ChangedFile(
                            filename=filename,
                            repo=repo_ref,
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

        # Запускаем фоновую обработку очереди
        asyncio.create_task(
            _process_queue_background(job.id, workspace_uuid)
        )

        return EdgeUpdateDocumentationResponse(
            jobId=str(job.id),
            filesFound=len(queue_items),
            message=(
                f"Найдено {len(queue_items)} файлов. "
                "Обработка запущена автоматически."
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


async def _process_queue_background(
    job_id: uuid.UUID,
    workspace_id: uuid.UUID,
) -> None:
    """Background task для обработки очереди документации."""
    print(f"[BG-TASK] Starting background queue processing for job {job_id}, workspace {workspace_id}", flush=True)
    
    processed_count = 0
    error_count = 0
    
    # Небольшая задержка перед стартом, чтобы основной запрос успел закоммититься
    await asyncio.sleep(1)
    
    while True:
        db: AsyncSession | None = None
        try:
            db = SessionLocal()
            print(f"[BG-TASK] Fetching next pending item for job {job_id}", flush=True)
            
            # Получить следующий pending элемент для этого job
            result = await db.execute(
                select(DocumentationQueue)
                .where(DocumentationQueue.job_id == job_id)
                .where(DocumentationQueue.status == "pending")
                .order_by(DocumentationQueue.created_at.asc())
                .limit(1)
                .with_for_update(skip_locked=True)
            )
            queue_item = result.scalars().first()
            
            if not queue_item:
                # Очередь пуста - финализируем и завершаем
                print(f"[BG-TASK] No pending items, finalizing job {job_id}", flush=True)
                await _finalize_completed_jobs(db)
                await db.commit()
                print(
                    f"[BG-TASK] Queue processing complete for job {job_id}: "
                    f"{processed_count} processed, {error_count} errors",
                    flush=True
                )
                break
            
            print(f"[BG-TASK] Processing file: {queue_item.file_path}", flush=True)
            
            # Обновляем статус на processing
            queue_item.status = "processing"
            queue_item.started_at = datetime.now(timezone.utc)
            
            job = await db.get(DocumentationUpdate, job_id)
            if job:
                job.current_file = queue_item.file_path
            await db.commit()
            
            file_path_copy = queue_item.file_path
            repo_name_copy = queue_item.repo_name
            branch_name_copy = queue_item.branch_name
            file_content_copy = queue_item.file_content
            queue_item_id = queue_item.id
            
            try:
                # Получаем конфиг провайдера
                service = GitProviderService(db)
                provider = await service.get_provider_config(str(workspace_id))
                print(f"[BG-TASK] Got provider config: {provider.provider}", flush=True)
                
                # Получаем содержимое файла
                file_content = file_content_copy
                if not file_content:
                    print(f"[BG-TASK] Fetching file content for {file_path_copy}", flush=True)
                    file_content = await service.get_file_content(
                        workspace_id=str(workspace_id),
                        repo=repo_name_copy,
                        file_path=file_path_copy,
                        branch=branch_name_copy,
                    )
                
                if not file_content:
                    raise ValueError("Failed to fetch file content")
                
                print(f"[BG-TASK] Generating documentation for {file_path_copy}", flush=True)
                
                # Генерируем документацию через AI
                ai_client = AIClient(db)
                documentation = await _generate_documentation(
                    ai_client,
                    workspace_id,
                    file_path_copy,
                    repo_name_copy,
                    branch_name_copy,
                    file_content,
                )
                
                print(f"[BG-TASK] Writing documentation to repo for {file_path_copy}", flush=True)
                
                # Записываем в Documentation репозиторий
                doc_path = (
                    f"{repo_name_copy}/{branch_name_copy}/"
                    f"{file_path_copy}.Doc(1).txt"
                )
                await _write_to_documentation_repo(
                    provider, doc_path, documentation,
                    db=db, workspace_id=workspace_id
                )
                
                # Успешно обработано - обновляем в новой сессии
                queue_item_refresh = await db.get(DocumentationQueue, queue_item_id)
                if queue_item_refresh:
                    queue_item_refresh.status = "success"
                    queue_item_refresh.completed_at = datetime.now(timezone.utc)
                    queue_item_refresh.error_message = None
                processed_count += 1
                
                print(f"[BG-TASK] Successfully processed: {file_path_copy}", flush=True)
                
            except Exception as exc:
                import traceback
                print(f"[BG-TASK] Error processing {file_path_copy}: {exc}", flush=True)
                print(f"[BG-TASK] Traceback: {traceback.format_exc()}", flush=True)
                queue_item_refresh = await db.get(DocumentationQueue, queue_item_id)
                if queue_item_refresh:
                    queue_item_refresh.status = "error"
                    queue_item_refresh.error_message = str(exc)
                    queue_item_refresh.completed_at = datetime.now(timezone.utc)
                error_count += 1
            
            # Обновляем прогресс job
            await _update_job_progress(db, job_id)
            await db.commit()
                
        except Exception as exc:
            import traceback
            print(f"[BG-TASK] Background queue error: {exc}", flush=True)
            print(f"[BG-TASK] Traceback: {traceback.format_exc()}", flush=True)
            error_count += 1
        finally:
            if db:
                await db.close()
        
        # Пауза между файлами (чтобы не перегружать API)
        await asyncio.sleep(2)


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
        if not user.is_super_admin:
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
