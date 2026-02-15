from __future__ import annotations

import uuid

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, status
from sqlalchemy import or_, select
from sqlalchemy.exc import ProgrammingError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.task import Task
from app.db.models.task_completion_estimation_job import TaskCompletionEstimationJob
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.edge_task_completion_estimation import (
    EdgeCheckActiveTaskCompletionEstimationRequest,
    EdgeCheckActiveTaskCompletionEstimationResponse,
    EdgeCheckTaskCompletionEstimationRequest,
    EdgeCheckTaskCompletionEstimationResponse,
    EdgeStartTaskCompletionEstimationRequest,
    EdgeStartTaskCompletionEstimationResponse,
    EdgeTaskCompletionEstimationResult,
)
from app.services.task_completion_estimation import (
    enqueue_task_completion_estimation,
    run_task_completion_estimation_job,
)

router = APIRouter(prefix="/edge", tags=["edge-ai"])


def _is_missing_table_error(exc: Exception, table_name: str) -> bool:
    text = str(exc).lower()
    table = table_name.lower()
    return table in text and ("does not exist" in text or "undefined table" in text)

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


async def _authenticate(
    db: AsyncSession,
    request: Request,
) -> tuple[AuthCredentials, dict]:
    auth_header = request.headers.get("Authorization") or ""
    if not auth_header.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Unauthorized",
        )
    token = auth_header.removeprefix("Bearer ").strip()
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Unauthorized",
        )
    return await _get_user_and_payload(db, token)


async def _resolve_workspace_id(
    db: AsyncSession,
    request: Request,
    workspace_id: str | None,
) -> tuple[AuthCredentials, str, dict]:
    auth_header = request.headers.get("Authorization") or ""
    if not auth_header.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Unauthorized",
        )
    token = auth_header.removeprefix("Bearer ").strip()
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Unauthorized",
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
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Workspace not found",
        )

    if not user.is_super_admin:
        membership = await WorkspaceMember.fetch_member(db, user.id, str(resolved_workspace_id))
        if not membership:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="User is not part of the workspace",
            )

    return user, str(resolved_workspace_id), payload


@router.post(
    "/start-task-completion-estimation",
    response_model=EdgeStartTaskCompletionEstimationResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def start_task_completion_estimation(
    payload: EdgeStartTaskCompletionEstimationRequest,
    request: Request,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
) -> EdgeStartTaskCompletionEstimationResponse:
    user, workspace_id, _ = await _resolve_workspace_id(db, request, payload.workspace_id)

    try:
        task_uuid = uuid.UUID(payload.task_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid task ID",
        ) from exc

    task = await db.get(Task, task_uuid)
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
    if task.workspace_id and str(task.workspace_id) != workspace_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Task does not belong to workspace",
        )

    if not task.started_at:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Task has no started_at timestamp",
        )
    if not task.assigned_to:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Task has no assignee",
        )

    job, created = await enqueue_task_completion_estimation(
        db,
        task=task,
        workspace_id=workspace_id,
        requested_by_user_id=user.id,
        force=payload.force,
        trigger_source="manual",
    )
    if not job:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unable to enqueue task completion estimation",
        )

    if created:
        background_tasks.add_task(
            run_task_completion_estimation_job,
            str(job.id),
            workspace_id,
        )

    return EdgeStartTaskCompletionEstimationResponse(
        job_id=str(job.id),
        status=job.status,
        stage=job.stage,
        message="Task completion estimation started" if created else "Resuming existing estimation job",
        resumed=not created,
    )


@router.post(
    "/check-task-completion-estimation",
    response_model=EdgeCheckTaskCompletionEstimationResponse,
)
async def check_task_completion_estimation(
    payload: EdgeCheckTaskCompletionEstimationRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeCheckTaskCompletionEstimationResponse:
    user, auth_payload = await _authenticate(db, request)

    try:
        job_uuid = uuid.UUID(payload.job_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid job ID",
        ) from exc

    try:
        job = await db.get(TaskCompletionEstimationJob, job_uuid)
    except ProgrammingError as exc:
        if _is_missing_table_error(exc, "task_completion_estimation_jobs"):
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Task completion estimation is not initialized",
            ) from exc
        raise
    if not job:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Task completion estimation job not found",
        )

    token_workspace_id = auth_payload.get("workspace_id")
    if not user.is_super_admin and str(job.workspace_id) != token_workspace_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied to this job",
        )

    result = None
    if isinstance(job.result, dict):
        result = EdgeTaskCompletionEstimationResult(
            estimated_hours=job.result.get("estimated_hours"),
            confidence=job.result.get("confidence"),
            reasoning=job.result.get("reasoning"),
            deterministic_hours=job.result.get("deterministic_hours"),
            wall_clock_hours=job.result.get("wall_clock_hours"),
            total_commits=job.result.get("total_commits"),
            relevant_commits=job.result.get("relevant_commits"),
            relevant_breakdown=job.result.get("relevant_breakdown"),
        )

    return EdgeCheckTaskCompletionEstimationResponse(
        status=job.status,
        stage=job.stage,
        progress=job.progress,
        total_commits=job.total_commits,
        processed_commits=job.processed_commits,
        relevant_commits=job.relevant_commits,
        result=result,
        error_message=job.error_message,
    )


@router.post(
    "/check-active-task-completion-estimation",
    response_model=EdgeCheckActiveTaskCompletionEstimationResponse,
)
async def check_active_task_completion_estimation(
    payload: EdgeCheckActiveTaskCompletionEstimationRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeCheckActiveTaskCompletionEstimationResponse:
    user, auth_payload = await _authenticate(db, request)

    try:
        task_uuid = uuid.UUID(payload.task_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid task ID",
        ) from exc

    try:
        active_job_result = await db.execute(
            select(TaskCompletionEstimationJob)
            .where(TaskCompletionEstimationJob.task_id == task_uuid)
            .where(
                or_(
                    TaskCompletionEstimationJob.status == "pending",
                    TaskCompletionEstimationJob.status == "processing",
                )
            )
            .order_by(TaskCompletionEstimationJob.created_at.desc())
        )
        active_job = active_job_result.scalars().first()
    except ProgrammingError as exc:
        if _is_missing_table_error(exc, "task_completion_estimation_jobs"):
            return EdgeCheckActiveTaskCompletionEstimationResponse(has_active_job=False)
        raise

    token_workspace_id = auth_payload.get("workspace_id")
    if active_job and not user.is_super_admin:
        if str(active_job.workspace_id) != token_workspace_id:
            return EdgeCheckActiveTaskCompletionEstimationResponse(has_active_job=False)

    if not active_job:
        return EdgeCheckActiveTaskCompletionEstimationResponse(
            has_active_job=False,
            job_id=None,
            status=None,
            stage=None,
            progress=None,
        )

    return EdgeCheckActiveTaskCompletionEstimationResponse(
        has_active_job=True,
        job_id=str(active_job.id),
        status=active_job.status,
        stage=active_job.stage,
        progress=active_job.progress,
    )
