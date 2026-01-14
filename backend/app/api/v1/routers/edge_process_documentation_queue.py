from __future__ import annotations

import base64
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote

import httpx
import logging
from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.deps import get_db, require_cron_secret
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.documentation_queue import DocumentationQueue
from app.db.models.documentation_update import DocumentationUpdate
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.db.models.workspace_secret import WorkspaceSecret

logger = logging.getLogger(__name__)

DOC_PROJECT_ID_KEY = "documentation_project_id"
from app.schemas.edge_process_documentation_queue import (
    EdgeProcessDocumentationQueueResponse,
)
from app.api.v1.routers.edge_index_documentation import run_index_documentation
from app.services.ai_client import AIClient
from app.services.git_providers import GitProviderConfig, GitProviderService

router = APIRouter(prefix="/edge", tags=["edge-documentation"])

DOCUMENTATION_PROJECT = "Documentation"
ACTION_KEY = "documentation_generation"
MAX_TOKENS = settings.documentation_generation_max_tokens


@dataclass(frozen=True)
class QueueContext:
    workspace_id: uuid.UUID
    provider: GitProviderConfig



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


async def _resolve_workspace_context(
    db: AsyncSession,
    request: Request,
    queue_workspace_id: uuid.UUID,
) -> QueueContext:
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

    resolved_workspace_id = token_workspace_id or workspace_id_header or str(
        queue_workspace_id
    )
    if not resolved_workspace_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Workspace ID is required",
        )

    if str(queue_workspace_id) != resolved_workspace_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Queue item workspace mismatch",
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

    service = GitProviderService(db)
    provider = await service.get_provider_config(resolved_workspace_id)

    return QueueContext(
        workspace_id=uuid.UUID(resolved_workspace_id),
        provider=provider,
    )


async def _fetch_next_queue_item(
    db: AsyncSession,
) -> DocumentationQueue | None:
    result = await db.execute(
        select(DocumentationQueue)
        .where(DocumentationQueue.status == "pending")
        .order_by(DocumentationQueue.created_at.asc())
        .limit(1)
        .with_for_update(skip_locked=True)
    )
    return result.scalars().first()


async def _update_job_progress(db: AsyncSession, job_id: uuid.UUID) -> None:
    result = await db.execute(
        select(DocumentationQueue).where(DocumentationQueue.job_id == job_id)
    )
    items = result.scalars().all()
    if not items:
        return

    success_count = sum(1 for item in items if item.status == "success")
    error_count = sum(1 for item in items if item.status == "error")
    total_processed = success_count + error_count
    total_files = len(items)

    details: list[dict[str, Any]] = [
        {
            "repo": item.repo_name,
            "branch": item.branch_name,
            "filename": item.file_path,
            "status": item.status,
            "error_message": item.error_message,
        }
        for item in items
        if item.status in {"success", "error"}
    ]

    update_payload = {
        "files_processed": total_files,
        "files_success": success_count,
        "files_error": error_count,
        "details": [
            {
                "status": "processing",
                "message": (
                    f"Обработано {total_processed}/{total_files} файлов"
                ),
            },
            *details,
        ],
    }
    job = await db.get(DocumentationUpdate, job_id)
    if job:
        for key, value in update_payload.items():
            setattr(job, key, value)


async def _finalize_completed_jobs(db: AsyncSession) -> None:
    result = await db.execute(
        select(DocumentationUpdate).where(DocumentationUpdate.status == "processing")
    )
    jobs = result.scalars().all()

    for job in jobs:
        pending_count = await db.scalar(
            select(func.count())
            .select_from(DocumentationQueue)
            .where(DocumentationQueue.job_id == job.id)
            .where(DocumentationQueue.status == "pending")
        )
        processing_count = await db.scalar(
            select(func.count())
            .select_from(DocumentationQueue)
            .where(DocumentationQueue.job_id == job.id)
            .where(DocumentationQueue.status == "processing")
        )

        if (pending_count or 0) > 0 or (processing_count or 0) > 0:
            continue

        stats_result = await db.execute(
            select(DocumentationQueue.status)
            .where(DocumentationQueue.job_id == job.id)
        )
        statuses = [row[0] for row in stats_result.all()]
        success_count = sum(1 for value in statuses if value == "success")
        error_count = sum(1 for value in statuses if value == "error")

        job.status = "complete"
        job.files_success = success_count
        job.files_error = error_count
        job.current_file = None
        job.details = [
            {
                "status": "complete",
                "message": (
                    f"Завершено: {success_count} успешно, {error_count} с ошибками"
                ),
            }
        ]

        if success_count > 0 and job.workspace_id:
            # Avoid an internal HTTP self-call (breaks behind reverse-proxy).
            await run_index_documentation(db, job.workspace_id)


async def _generate_documentation(
    ai_client: AIClient,
    workspace_id: uuid.UUID,
    file_path: str,
    repo_name: str,
    branch_name: str,
    file_content: str,
) -> str:
    system_prompt = (
        "Ты - технический писатель. Твоя задача - создать подробную "
        "документацию на русском языке для предоставленного кода.\n\n"
        "Структура документации:\n"
        "1. **Название файла и путь**\n"
        "2. **Краткое описание** - что делает этот код (2-3 предложения)\n"
        "3. **Основные компоненты**:\n"
        "   - Классы и их методы\n"
        "   - Функции и их параметры\n"
        "   - Важные переменные и константы\n"
        "4. **Логика работы** - пошаговое описание алгоритма\n"
        "5. **Зависимости** - какие библиотеки и модули используются\n"
        "6. **Примечания** - особенности реализации, потенциальные улучшения\n\n"
        "Пиши чётко, структурировано, используй маркированные списки. "
        "Документация должна быть понятна разработчику, который не знаком с "
        "проектом."
    )

    user_prompt = (
        "Создай документацию для следующего файла:\n\n"
        f"Репозиторий: {repo_name}\n"
        f"Ветка: {branch_name}\n"
        f"Файл: {file_path}\n\n"
        "Код:\n"
        "```\n"
        f"{file_content}\n"
        "```"
    )

    return await ai_client.chat(
        action_key=ACTION_KEY,
        workspace_id=workspace_id,
        messages=[
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        max_tokens=MAX_TOKENS,
    )


async def _get_saved_doc_project_id(db: AsyncSession, workspace_id: uuid.UUID) -> int | None:
    """Get saved Documentation project ID from workspace_secrets."""
    result = await db.execute(
        select(WorkspaceSecret).where(
            WorkspaceSecret.workspace_id == workspace_id,
            WorkspaceSecret.secret_key == DOC_PROJECT_ID_KEY
        )
    )
    secret = result.scalar_one_or_none()
    if secret:
        try:
            return int(secret.secret_value)
        except (ValueError, TypeError):
            return None
    return None


async def _save_doc_project_id(db: AsyncSession, workspace_id: uuid.UUID, project_id: int) -> None:
    """Save Documentation project ID to workspace_secrets."""
    existing = await db.execute(
        select(WorkspaceSecret).where(
            WorkspaceSecret.workspace_id == workspace_id,
            WorkspaceSecret.secret_key == DOC_PROJECT_ID_KEY
        )
    )
    secret = existing.scalar_one_or_none()
    if secret:
        secret.secret_value = str(project_id)
        secret.updated_at = datetime.now(timezone.utc)
    else:
        db.add(WorkspaceSecret(
            workspace_id=workspace_id,
            secret_key=DOC_PROJECT_ID_KEY,
            secret_value=str(project_id)
        ))
    await db.commit()
    logger.info("Saved documentation_project_id=%d for workspace=%s", project_id, workspace_id)


async def _write_to_documentation_repo(
    provider: GitProviderConfig,
    path: str,
    content: str,
    db: AsyncSession | None = None,
    workspace_id: uuid.UUID | None = None,
) -> None:
    if provider.provider == "gitlab":
        await _write_to_gitlab(provider, path, content, db, workspace_id)
        return
    if provider.provider == "github":
        await _write_to_github(provider, path, content)
        return
    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST, detail="Unsupported git provider"
    )


async def _write_to_gitlab(
    provider: GitProviderConfig,
    path: str,
    content: str,
    db: AsyncSession | None = None,
    workspace_id: uuid.UUID | None = None,
) -> None:
    timeout = httpx.Timeout(30.0)
    async with httpx.AsyncClient(timeout=timeout) as client:
        headers = {
            "PRIVATE-TOKEN": provider.token,
            "Content-Type": "application/json",
        }
        
        doc_project_id: int | None = None
        
        # Try to use saved project ID first
        if db and workspace_id:
            doc_project_id = await _get_saved_doc_project_id(db, workspace_id)
            if doc_project_id:
                # Verify project still exists
                verify_resp = await client.get(
                    f"{provider.base_url}/projects/{doc_project_id}",
                    headers=headers,
                )
                if verify_resp.status_code == 200:
                    project_data = verify_resp.json()
                    if project_data.get("name") == DOCUMENTATION_PROJECT:
                        logger.info(
                            "Using saved Documentation project: id=%d, path=%s",
                            doc_project_id, project_data.get("path_with_namespace")
                        )
                    else:
                        logger.warning(
                            "Saved project_id=%d name changed, searching...",
                            doc_project_id
                        )
                        doc_project_id = None
                else:
                    logger.warning(
                        "Saved project_id=%d not found, searching...",
                        doc_project_id
                    )
                    doc_project_id = None
        
        # Search for project if we don't have a valid saved ID
        if not doc_project_id:
            projects_response = await client.get(
                f"{provider.base_url}/projects",
                headers=headers,
                params={
                    "search": DOCUMENTATION_PROJECT,
                    "min_access_level": 10,
                    "order_by": "created_at",
                    "sort": "asc",
                },
            )
            if projects_response.status_code >= 400:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail="Failed to find Documentation project",
                )
            projects = projects_response.json()
            doc_project = next(
                (
                    project
                    for project in projects
                    if project.get("name") == DOCUMENTATION_PROJECT
                ),
                None,
            )
            if not doc_project:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Documentation project not found",
                )
            doc_project_id = doc_project["id"]
            logger.info(
                "Found Documentation project by search: id=%d, path=%s, created_at=%s",
                doc_project_id, doc_project.get("path_with_namespace"), doc_project.get("created_at")
            )
            
            # Save the project ID for future use
            if db and workspace_id:
                await _save_doc_project_id(db, workspace_id, doc_project_id)

        encoded_path = quote(path, safe="")
        exists_response = await client.get(
            f"{provider.base_url}/projects/{doc_project_id}/repository/files/{encoded_path}",
            headers=headers,
            params={"ref": "main"},
        )
        file_exists = exists_response.status_code < 400
        method = client.put if file_exists else client.post
        response = await method(
            f"{provider.base_url}/projects/{doc_project_id}/repository/files/{encoded_path}",
            headers=headers,
            json={
                "branch": "main",
                "content": content,
                "commit_message": f"Update documentation for {path}",
                "encoding": "text",
            },
        )
        if response.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"GitLab error: {response.text}",
            )


async def _write_to_github(
    provider: GitProviderConfig,
    path: str,
    content: str,
) -> None:
    timeout = httpx.Timeout(30.0)
    async with httpx.AsyncClient(timeout=timeout) as client:
        base_url = (provider.base_url or "https://api.github.com").rstrip("/")
        headers = {
            "Authorization": f"token {provider.token}",
            "Accept": "application/vnd.github.v3+json",
        }

        # Resolve Documentation repository full_name (GitHub requires owner/repo).
        repo_full_name: str | None = None
        default_branch: str | None = None
        page = 1
        while True:
            resp = await client.get(
                f"{base_url}/user/repos",
                headers=headers,
                params={"per_page": 100, "page": page, "sort": "updated"},
            )
            if resp.status_code >= 400:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail=f"GitHub repos error: {resp.text}",
                )
            batch = resp.json() or []
            if not batch:
                break
            for repo in batch:
                if repo.get("name") == DOCUMENTATION_PROJECT:
                    repo_full_name = repo.get("full_name")
                    default_branch = repo.get("default_branch")
                    break
            if repo_full_name or len(batch) < 100:
                break
            page += 1

        if not repo_full_name:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Documentation repository not found",
            )

        branch = default_branch or "main"
        encoded_path = quote(path, safe="/")

        file_response = await client.get(
            f"{base_url}/repos/{repo_full_name}/contents/{encoded_path}",
            headers=headers,
            params={"ref": branch},
        )
        existing_file = file_response.json() if file_response.status_code < 400 else {}

        payload: dict[str, Any] = {
            "message": f"Update documentation for {path}",
            "content": base64.b64encode(content.encode("utf-8")).decode("utf-8"),
            "branch": branch,
        }
        sha = existing_file.get("sha") if isinstance(existing_file, dict) else None
        if sha:
            payload["sha"] = sha

        response = await client.put(
            f"{base_url}/repos/{repo_full_name}/contents/{encoded_path}",
            headers=headers,
            json=payload,
        )
        if response.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"GitHub error: {response.text}",
            )


@router.post(
    "/process-documentation-queue",
    response_model=EdgeProcessDocumentationQueueResponse,
)
async def process_documentation_queue(
    request: Request,
    db: AsyncSession = Depends(get_db),
    _: None = Depends(require_cron_secret),
) -> EdgeProcessDocumentationQueueResponse:
    async with db.begin():
        queue_item = await _fetch_next_queue_item(db)
        if queue_item:
            queue_item.status = "processing"
            queue_item.started_at = datetime.now(timezone.utc)
            job = await db.get(DocumentationUpdate, queue_item.job_id)
            if job:
                job.current_file = queue_item.file_path

    if not queue_item:
        await _finalize_completed_jobs(db)
        await db.commit()
        return EdgeProcessDocumentationQueueResponse(
            success=True,
            message="No pending items",
        )

    if not queue_item.workspace_id:
        queue_item.status = "error"
        queue_item.error_message = "No workspace_id assigned to queue item"
        queue_item.completed_at = datetime.now(timezone.utc)
        await db.commit()
        return EdgeProcessDocumentationQueueResponse(
            success=False,
            message="Queue item missing workspace_id",
            file=queue_item.file_path,
            job_id=str(queue_item.job_id),
        )

    try:
        context = await _resolve_workspace_context(
            db, request, queue_item.workspace_id
        )
        service = GitProviderService(db)
        file_content = queue_item.file_content
        if not file_content:
            file_content = await service.get_file_content(
                workspace_id=str(context.workspace_id),
                repo=queue_item.repo_name,
                file_path=queue_item.file_path,
                branch=queue_item.branch_name,
            )

        if not file_content:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Failed to fetch file content",
            )

        ai_client = AIClient(db)
        documentation = await _generate_documentation(
            ai_client,
            context.workspace_id,
            queue_item.file_path,
            queue_item.repo_name,
            queue_item.branch_name,
            file_content,
        )

        doc_path = (
            f"{queue_item.repo_name}/{queue_item.branch_name}/"
            f"{queue_item.file_path}.Doc(1).txt"
        )
        await _write_to_documentation_repo(
            context.provider, doc_path, documentation,
            db=db, workspace_id=context.workspace_id
        )

        queue_item.status = "success"
        queue_item.completed_at = datetime.now(timezone.utc)
        queue_item.error_message = None
        await _update_job_progress(db, queue_item.job_id)
        await _finalize_completed_jobs(db)
        await db.commit()

        return EdgeProcessDocumentationQueueResponse(
            success=True,
            message="Task complete",
            file=queue_item.file_path,
            job_id=str(queue_item.job_id),
        )
    except Exception as exc:  # noqa: BLE001 - parity with edge function
        queue_item.status = "error"
        queue_item.error_message = str(exc)
        queue_item.completed_at = datetime.now(timezone.utc)
        await _update_job_progress(db, queue_item.job_id)
        await db.commit()
        return EdgeProcessDocumentationQueueResponse(
            success=False,
            message=str(exc),
            file=queue_item.file_path,
            job_id=str(queue_item.job_id),
        )
