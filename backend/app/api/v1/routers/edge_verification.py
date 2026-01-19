from __future__ import annotations

import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.deps import get_db
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.task import Task
from app.db.models.verification_job import VerificationJob
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.db.session import SessionLocal
from app.schemas.edge_verification import (
    EdgeCheckVerificationRequest,
    EdgeCheckVerificationResponse,
    EdgeContinueVerificationChatRequest,
    EdgeContinueVerificationChatResponse,
    EdgeStartVerificationRequest,
    EdgeStartVerificationResponse,
)
from app.services.ai_client import AIClient
from app.services.git_providers import GitProviderService

router = APIRouter(prefix="/edge", tags=["edge-ai"])

ACTION_KEY_START = "code_verification"
ACTION_KEY_CONTINUE = "continue_verification"
MAX_TOKENS_START = settings.verification_start_max_tokens
MAX_TOKENS_CONTINUE = settings.verification_continue_max_tokens
MAX_HISTORY_CONTENT_LENGTH = 100_000  # Maximum characters for history entry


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


def _build_files_context(files: list[dict]) -> str:
    entries = []
    for file_item in files:
        additions = file_item.get("additions")
        deletions = file_item.get("deletions")
        changes = ""
        if additions is not None and deletions is not None:
            changes = f"+{additions} -{deletions} changes"
        content = file_item.get("content") or "Content not available"
        entries.append(
            "\n".join(
                [
                    f"### File: {file_item.get('filename')} ({file_item.get('status')})",
                    changes,
                    "",
                    "```",
                    content,
                    "```",
                ]
            ).strip()
        )
    return "\n\n".join(entries)


def _format_history_entry(entry: dict, index: int) -> str:
    result = entry.get("result") or {}
    commit_sha = entry.get("commitSha") or entry.get("commit_sha") or ""
    timestamp = entry.get("timestamp") or ""
    passed = entry.get("passed", result.get("passed"))
    confidence = entry.get("confidence", result.get("confidence"))
    feedback = entry.get("feedback", result.get("feedback"))
    issues = entry.get("issues", result.get("issues")) or []
    issues_text = ""
    if isinstance(issues, list) and issues:
        issues_text = "- Issues:\n" + "\n".join(f"  * {issue}" for issue in issues)
    return (
        "\n".join(
            [
                f"### Verification {index + 1} ({timestamp})",
                f"- Commit: {commit_sha}",
                f"- Result: {'PASSED' if passed else 'FAILED'}",
                f"- Confidence: {confidence}%",
                f"- Feedback: {feedback}",
                issues_text,
            ]
        )
    ).strip()


def _build_history_context(verification_history: list[dict]) -> str:
    if not verification_history:
        return ""
    entries = [
        _format_history_entry(entry, index)
        for index, entry in enumerate(verification_history)
    ]
    return "\n\n## Previous Verification History:\n" + "\n".join(entries)


async def _run_verification_job(
    job_id: uuid.UUID,
    workspace_id: str,
    user_id: uuid.UUID | None,
) -> None:
    async with SessionLocal() as db:
        job = await db.get(VerificationJob, job_id)
        if not job:
            return
        now = datetime.now(timezone.utc)
        job.status = "processing"
        job.updated_at = now
        await db.commit()

        try:
            git_service = GitProviderService(db)
            commit_payload = await git_service.get_commit_files_full(
                workspace_id, job.repo, job.commit_sha
            )
            files = commit_payload.get("files") or []
            commit_info = commit_payload.get("commit") or {}

            verification_history: list[dict] = []
            task = None
            if job.task_id:
                task = await db.get(Task, job.task_id)
                if task and task.verification_history:
                    if isinstance(task.verification_history, list):
                        verification_history = list(task.verification_history)[-2:]

            files_context = _build_files_context(files)
            history_context = _build_history_context(verification_history)
            prompt = (
                "You are a senior code reviewer. Analyze the following code changes and "
                "determine if they correctly implement the task requirements.\n\n"
                "## Task Description:\n"
                f"{job.task_description}\n\n"
                "## Commit Information:\n"
                f"- SHA: {job.commit_sha}\n"
                f"- Message: {commit_info.get('message')}\n"
                f"- Author: {commit_info.get('author')}\n"
                f"- Date: {commit_info.get('date')}\n\n"
                "## Changed Files:\n"
                f"{files_context}\n"
                f"{history_context}\n\n"
                "## Your Task:\n"
                "Analyze the code and provide a detailed assessment. You MUST respond "
                "with a valid JSON object in this exact format:\n\n"
                "{\n"
                '  "passed": boolean,\n'
                '  "confidence": number (0-100) of complete,\n'
                '  "feedback": "string with detailed explanation",\n'
                '  "issues": ["array", "of", "specific", "issues", "found"]\n'
                "}\n\n"
                "Be meticulous but fair in deciding whether the code implements what "
                "is required in the task description."
            )

            client = AIClient(db)
            parsed_response, raw_response = await client.chat_json(
                action_key=ACTION_KEY_START,
                workspace_id=uuid.UUID(workspace_id),
                messages=[
                    {
                        "role": "system",
                        "content": (
                            "You are a senior code reviewer. Respond only with valid JSON."
                        ),
                    },
                    {"role": "user", "content": prompt},
                ],
                max_tokens=MAX_TOKENS_START,
            )

            passed = parsed_response.get("passed")
            confidence = parsed_response.get("confidence")
            feedback = parsed_response.get("feedback")
            if not isinstance(passed, bool) or not isinstance(confidence, (int, float)):
                raise ValueError("AI response missing required fields")
            if not isinstance(feedback, str):
                raise ValueError("AI response missing required fields")

            issues = parsed_response.get("issues")
            if not isinstance(issues, list):
                issues = []

            now = datetime.now(timezone.utc)

            if task:
                new_entry = {
                    "timestamp": now.isoformat(),
                    "commit_sha": job.commit_sha,
                    "commit_message": commit_info.get("message"),
                    "commit_author": commit_info.get("author"),
                    "files_changed": len(files),
                    "changes_diff": files_context,
                    "result": {
                        "passed": passed,
                        "confidence": confidence,
                        "feedback": feedback,
                        "issues": issues,
                    },
                }

                # Determine whether to save this entry to history
                files_context_length = len(files_context)
                should_save_to_history = True

                if not passed:  # Only apply restrictions for failed verifications
                    if files_context_length > MAX_HISTORY_CONTENT_LENGTH:
                        # Too large - don't save to avoid context overflow
                        should_save_to_history = False
                        print(
                            f"[VERIFICATION] Skipping history save: content too large "
                            f"({files_context_length} chars)",
                            flush=True,
                        )
                    else:
                        # Small enough to save, but limit to 1 entry only
                        verification_history = []  # Clear previous history, keep only current
                        print(
                            f"[VERIFICATION] Limiting history to 1 entry "
                            f"({files_context_length} chars)",
                            flush=True,
                        )

                if should_save_to_history:
                    updated_history = list(verification_history) + [new_entry]
                else:
                    updated_history = list(verification_history)  # Keep existing, don't add new

                task.code_review_passed = passed
                task.commit_sha = job.commit_sha
                task.verification_history = updated_history
                task.ai_verification_context = prompt
                task.ai_full_response = raw_response
                task.ai_reasoning_summary = {
                    "passed": passed,
                    "confidence": confidence,
                    "feedback": feedback,
                    "issues": issues,
                }
                task.last_ai_verification_at = now
                if user_id:
                    task.last_ai_verification_by = user_id
                task.updated_at = now

            job.status = "completed"
            job.result = {
                "passed": passed,
                "confidence": confidence,
                "feedback": feedback,
                "issues": issues,
                "commitInfo": {
                    "sha": job.commit_sha,
                    "message": commit_info.get("message"),
                    "author": commit_info.get("author"),
                    "date": commit_info.get("date"),
                },
            }
            job.completed_at = now
            job.updated_at = now
            await db.commit()
        except Exception as exc:
            now = datetime.now(timezone.utc)
            job.status = "failed"
            job.error_message = str(exc)
            job.completed_at = now
            job.updated_at = now
            await db.commit()


@router.post(
    "/start-verification",
    response_model=EdgeStartVerificationResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def start_verification(
    payload: EdgeStartVerificationRequest,
    request: Request,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
) -> EdgeStartVerificationResponse:
    if not payload.repo or not payload.commit_sha or not payload.task_description:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Missing required parameters",
        )

    user, workspace_id = await _resolve_workspace_id(
        db, request, payload.workspace_id
    )

    try:
        task_uuid = uuid.UUID(payload.task_id) if payload.task_id else None
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid task ID",
        ) from exc
    if task_uuid:
        task = await db.get(Task, task_uuid)
        if not task:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Task not found"
            )
        if task.workspace_id and str(task.workspace_id) != workspace_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Task does not belong to workspace",
            )

    # Check for active verification jobs for this task
    if task_uuid:
        active_job_result = await db.execute(
            select(VerificationJob).where(
                VerificationJob.task_id == task_uuid,
                VerificationJob.status == "pending"
            )
        )
        active_job = active_job_result.scalars().first()
        if active_job:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="A verification job is already running for this task"
            )

        # Check cooldown (20 minutes)
        COOLDOWN_MINUTES = 20
        if task and task.last_ai_verification_at:
            last_verification = task.last_ai_verification_at
            if last_verification.tzinfo is None:
                last_verification = last_verification.replace(tzinfo=timezone.utc)
            now = datetime.now(timezone.utc)
            diff_minutes = (now - last_verification).total_seconds() / 60
            if diff_minutes < COOLDOWN_MINUTES:
                remaining = int(COOLDOWN_MINUTES - diff_minutes)
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail=f"Please wait {remaining} minutes before starting another verification"
                )

    job = VerificationJob(
        task_id=task_uuid,
        repo=payload.repo,
        commit_sha=payload.commit_sha,
        task_description=payload.task_description,
        status="pending",
    )
    db.add(job)
    await db.commit()
    await db.refresh(job)

    background_tasks.add_task(
        _run_verification_job,
        job.id,
        workspace_id,
        user.id,
    )

    return EdgeStartVerificationResponse(
        jobId=str(job.id),
        status="pending",
        message="Verification started in background",
    )


@router.post(
    "/check-verification",
    response_model=EdgeCheckVerificationResponse,
)
async def check_verification(
    payload: EdgeCheckVerificationRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeCheckVerificationResponse:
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
    user, payload_data = await _get_user_and_payload(db, token)
    token_workspace_id = payload_data.get("workspace_id")

    try:
        job_uuid = uuid.UUID(payload.job_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid job ID",
        ) from exc

    result = await db.execute(
        select(VerificationJob, Task).outerjoin(
            Task, VerificationJob.task_id == Task.id
        ).where(VerificationJob.id == job_uuid)
    )
    row = result.first()
    if not row:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Verification job not found"
        )
    job, task = row
    task_workspace_id = str(task.workspace_id) if task and task.workspace_id else None

    if token_workspace_id and task_workspace_id and token_workspace_id != task_workspace_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied: verification job belongs to another workspace",
        )

    resolved_workspace_id = task_workspace_id or token_workspace_id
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

    if not user.is_super_admin:
        membership = await WorkspaceMember.fetch_member(
            db, user.id, str(resolved_workspace_id)
        )
        if not membership:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="User is not part of the workspace",
            )

    return EdgeCheckVerificationResponse(
        jobId=str(job.id),
        status=job.status,
        result=job.result,
        errorMessage=job.error_message,
        createdAt=job.created_at,
        updatedAt=job.updated_at,
        completedAt=job.completed_at,
    )


@router.post(
    "/continue-verification-chat",
    response_model=EdgeContinueVerificationChatResponse,
)
async def continue_verification_chat(
    payload: EdgeContinueVerificationChatRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeContinueVerificationChatResponse:
    if not payload.messages:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Messages array is required",
        )
    _, workspace_id = await _resolve_workspace_id(db, request, payload.workspace_id)

    system_prompt = (
        "You are a helpful code reviewer. You previously reviewed code and now the admin "
        "has follow-up questions."
    )
    conversation_messages = [
        {"role": "system", "content": system_prompt},
        {"role": "assistant", "content": f"Original context:\n\n{payload.original_context}"},
        *[{"role": item.role, "content": item.content} for item in payload.messages],
    ]

    client = AIClient(db)
    response_text = await client.chat(
        action_key=ACTION_KEY_CONTINUE,
        workspace_id=uuid.UUID(workspace_id),
        messages=conversation_messages,
        max_tokens=MAX_TOKENS_CONTINUE,
    )

    if not response_text:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to get AI response",
        )

    return EdgeContinueVerificationChatResponse(response=response_text)
