from __future__ import annotations

import logging
import re
from datetime import datetime, timedelta, timezone
from typing import Any
import uuid

from fastapi import HTTPException, status
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.db.models.task import Task
from app.db.models.profile import Profile
from app.db.models.workspace_member import WorkspaceMember
from app.db.models.auth_credentials import AuthCredentials
from app.schemas.task import TaskVerifyResponse
from app.services.ai_client import AIClient
from app.services.git_providers import GitProviderService

logger = logging.getLogger(__name__)


TRUSTED_EXTENSIONS = [".py", ".js", ".jsx", ".bsl", ".cs", ".sh"]
TRUSTED_FILE_LIMIT = 50000


async def create_task(
    db: AsyncSession,
    *,
    workspace_id: str,
    assigned_by: uuid.UUID,
    payload: dict[str, Any],
) -> Task:
    if not workspace_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Workspace ID required",
        )

    priority = payload.get("priority")
    
    # Convert deadline from string to datetime if needed, normalize empty strings to None
    deadline = payload.get("deadline")
    if isinstance(deadline, str):
        deadline = deadline.strip() or None
        if deadline:
            try:
                deadline = datetime.fromisoformat(deadline.replace("Z", "+00:00"))
            except ValueError:
                deadline = None

    # Normalize assigned_to (empty string -> None)
    assigned_to = payload.get("assigned_to")
    if isinstance(assigned_to, str) and not assigned_to.strip():
        assigned_to = None
    else:
        assigned_to = assigned_to if assigned_to else None
    
    # Determine estimate_on_completion default value
    estimate_on_completion = payload.get("estimate_on_completion")
    
    if estimate_on_completion is None and assigned_to:
        # Check if assignee has auto_time_enabled
        try:
            assigned_uuid = uuid.UUID(assigned_to)
            profile_result = await db.execute(
                select(Profile).where(Profile.user_id == assigned_uuid)
            )
            profile = profile_result.scalars().first()
            
            # If auto_time enabled — disable estimate_on_completion (they're mutually exclusive)
            # If auto_time disabled — enable estimate_on_completion by default
            if profile:
                estimate_on_completion = not profile.auto_time_enabled
            else:
                estimate_on_completion = True  # Default to enabled
        except (ValueError, TypeError):
            estimate_on_completion = True  # Default to enabled if UUID is invalid
    elif estimate_on_completion is None:
        estimate_on_completion = False  # No assignee, default to disabled
    
    task = Task(
        workspace_id=workspace_id,
        assigned_by=assigned_by,
        title=payload["title"],
        description=payload.get("description"),
        assigned_to=assigned_to,
        priority=priority if priority is not None else 5,
        deadline=deadline,
        status="pending",
        estimate_on_completion=estimate_on_completion,
    )
    db.add(task)
    await db.commit()
    await db.refresh(task)
    return task


def _apply_filters(query, filters: dict[str, Any]):
    if statuses := filters.get("status"):
        query = query.where(Task.status.in_(statuses))
    if "assigned_to" in filters:
        assigned_to = filters.get("assigned_to")
        if assigned_to is None:
            query = query.where(Task.assigned_to.is_(None))
        else:
            query = query.where(Task.assigned_to == assigned_to)
    if "assigned_by" in filters:
        assigned_by = filters.get("assigned_by")
        if assigned_by is None:
            query = query.where(Task.assigned_by.is_(None))
        else:
            query = query.where(Task.assigned_by == assigned_by)
    if search := filters.get("search"):
        like_term = f"%{search}%"
        query = query.where(
            or_(Task.title.ilike(like_term), Task.description.ilike(like_term))
        )
    if deadline_before := filters.get("deadline_before"):
        query = query.where(Task.deadline <= deadline_before)
    if deadline_after := filters.get("deadline_after"):
        query = query.where(Task.deadline >= deadline_after)
    if filters.get("priority_min") is not None:
        query = query.where(Task.priority >= filters["priority_min"])
    if filters.get("priority_max") is not None:
        query = query.where(Task.priority <= filters["priority_max"])
    if github_repo := filters.get("github_repo"):
        query = query.where(Task.github_repo == github_repo)
    if branch := filters.get("branch"):
        query = query.where(Task.branch == branch)
    if filters.get("code_review_passed") is not None:
        query = query.where(Task.code_review_passed == filters["code_review_passed"])
    return query


async def list_tasks(
    db: AsyncSession,
    *,
    workspace_id: str,
    user_id: uuid.UUID,
    is_admin: bool,
    filters: dict[str, Any],
    pagination: dict[str, Any],
    sort: dict[str, Any],
) -> tuple[list[Task], int]:
    base_query = select(Task).where(Task.workspace_id == workspace_id)
    if not is_admin:
        base_query = base_query.where(Task.assigned_to == user_id)

    base_query = _apply_filters(base_query, filters)

    sort_field = getattr(Task, sort.get("field", "created_at"), Task.created_at)
    if sort.get("direction", "desc") == "asc":
        base_query = base_query.order_by(sort_field.asc())
    else:
        base_query = base_query.order_by(sort_field.desc())

    limit = pagination.get("limit", 50)
    offset = pagination.get("offset", 0)
    paged_query = base_query.limit(limit).offset(offset)

    count_query = select(func.count()).select_from(Task).where(
        Task.workspace_id == workspace_id
    )
    if not is_admin:
        count_query = count_query.where(Task.assigned_to == user_id)
    count_query = _apply_filters(count_query, filters)

    total_result = await db.execute(count_query)
    total = total_result.scalar_one() or 0

    result = await db.execute(paged_query)
    tasks = result.scalars().all()
    return tasks, total


async def update_task(
    db: AsyncSession,
    *,
    workspace_id: str,
    task_id: str,
    user_id: uuid.UUID,
    is_admin: bool,
    patch: dict[str, Any],
) -> Task:
    result = await db.execute(
        select(Task).where(Task.id == task_id, Task.workspace_id == workspace_id)
    )
    task = result.scalars().first()
    if not task:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Task not found"
        )

    if not is_admin:
        if task.assigned_to != user_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only assigned members can update task status",
            )
        allowed_fields = {
            "status",
            "completed_at",
            "github_repo",
            "commit_sha",
            "branch",
            "code_review_passed",
            "last_ai_verification_at",
            "last_ai_verification_by",
            "verification_history",
            "ai_verification_context",
            "ai_reasoning_summary",
            "ai_full_response",
        }
        extra_fields = set(patch.keys()) - allowed_fields
        if extra_fields:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only assigned members can update task status",
            )

    reset_criteria = False
    if "title" in patch and patch.get("title") != task.title:
        reset_criteria = True
    if "description" in patch and patch.get("description") != task.description:
        reset_criteria = True
    if reset_criteria:
        patch["file_finder_criteria"] = []

    now = datetime.now(timezone.utc)
    
    # Handle status transitions
    if "status" in patch:
        status_value = patch["status"]
        
        # When moving to in_progress — record started_at
        if status_value == "in_progress" and task.status != "in_progress":
            if task.started_at is None:
                patch["started_at"] = now
        
        # When completing task
        if status_value == "completed":
            if patch.get("completed_at") is None:
                patch["completed_at"] = now
            
            # Trigger time estimation from commits if enabled
            logger.info(f"[TASK COMPLETION] Task {task.id} completed")
            logger.info(f"[TASK COMPLETION] estimate_on_completion: {task.estimate_on_completion}")
            logger.info(f"[TASK COMPLETION] started_at: {task.started_at}")
            logger.info(f"[TASK COMPLETION] completed_at: {patch.get('completed_at')}")
            
            if task.estimate_on_completion and task.started_at:
                # Late import to avoid circular dependency
                from app.api.v1.routers.edge_estimate_task_completion import (
                    estimate_task_from_commits,
                )
                
                try:
                    logger.info(
                        f"[TASK ESTIMATION] Starting commit-based time estimation for task {task.id}"
                    )
                    logger.info(f"[TASK ESTIMATION] Task title: {task.title}")
                    logger.info(f"[TASK ESTIMATION] Assigned to: {task.assigned_to}")
                    
                    estimated_hours, reasoning = await estimate_task_from_commits(
                        db, task, patch["completed_at"]
                    )
                    
                    logger.info(f"[TASK ESTIMATION] Result: estimated_hours={estimated_hours}")
                    logger.info(f"[TASK ESTIMATION] Result: reasoning={reasoning}")
                    
                    if estimated_hours is not None:
                        patch["estimated_hours"] = estimated_hours
                        logger.info(
                            f"[TASK ESTIMATION SUCCESS] Task {task.id} estimated at {estimated_hours} hours"
                        )
                    else:
                        logger.warning(
                            f"[TASK ESTIMATION FAILED] Task {task.id} estimation returned None: {reasoning}"
                        )
                except Exception as e:
                    # Log error but don't fail task completion
                    logger.error(
                        f"[TASK ESTIMATION ERROR] Failed to estimate task hours for task {task.id}: {e}"
                    )
                    logger.exception(e)
            else:
                if not task.estimate_on_completion:
                    logger.info(f"[TASK ESTIMATION SKIP] estimate_on_completion is False for task {task.id}")
                if not task.started_at:
                    logger.info(f"[TASK ESTIMATION SKIP] started_at is None for task {task.id}")
        else:
            if "completed_at" not in patch:
                patch["completed_at"] = None

    for key, value in patch.items():
        setattr(task, key, value)

    task.updated_at = now
    await db.commit()
    await db.refresh(task)
    return task


async def delete_task(
    db: AsyncSession,
    *,
    workspace_id: str,
    task_id: str,
) -> None:
    result = await db.execute(
        select(Task).where(Task.id == task_id, Task.workspace_id == workspace_id)
    )
    task = result.scalars().first()
    if not task:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Task not found"
        )
    await db.delete(task)
    await db.commit()


async def toggle_checkbox(
    db: AsyncSession,
    *,
    workspace_id: str,
    task_id: str,
    user_id: uuid.UUID,
    checkbox_index: int,
    checked: bool,
) -> Task:
    """Toggle a checkbox in task description.
    
    Only updates the specific checkbox line, preserving all other content.
    Allowed for assigned users and admins.
    """
    result = await db.execute(
        select(Task).where(Task.id == task_id, Task.workspace_id == workspace_id)
    )
    task = result.scalars().first()
    if not task:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Task not found"
        )
    
    # Check if user is assigned or admin
    is_assigned = task.assigned_to == user_id
    is_admin = False
    
    if not is_assigned:
        membership = await db.execute(
            select(WorkspaceMember).where(
                WorkspaceMember.user_id == user_id,
                WorkspaceMember.workspace_id == workspace_id,
            )
        )
        member = membership.scalars().first()
        if member and member.role in ("admin", "super_admin"):
            is_admin = True
    
    if not is_assigned and not is_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only assigned user or admin can toggle checkboxes",
        )
    
    if not task.description:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Task has no description",
        )
    
    lines = task.description.split('\n')
    checkbox_pattern = re.compile(r'^(\s*-\s*\[)([ xX])(\]\s*.*)$')
    
    current_checkbox_index = 0
    found = False
    
    for i, line in enumerate(lines):
        match = checkbox_pattern.match(line)
        if match:
            if current_checkbox_index == checkbox_index:
                # Toggle this checkbox
                new_state = 'x' if checked else ' '
                lines[i] = f"{match.group(1)}{new_state}{match.group(3)}"
                found = True
                break
            current_checkbox_index += 1
    
    if not found:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Checkbox at index {checkbox_index} not found",
        )
    
    task.description = '\n'.join(lines)
    task.updated_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(task)
    return task


def _build_history_context(verification_history: list[dict]) -> str:
    if not verification_history:
        return ""
    entries: list[str] = []
    for index, attempt in enumerate(verification_history):
        timestamp = attempt.get("timestamp") or ""
        attempt_type = attempt.get("type") or "commit"
        result = attempt.get("result") or {}

        if attempt_type == "file_finder":
            files_found = result.get("files_found") or []
            feedback = result.get("feedback") or result.get("reasoning") or ""
            entries.append(
                "\n".join(
                    [
                        f"Attempt {index + 1} ({timestamp}):",
                        "Method: File Finder",
                        f"Result: {'PASSED' if result.get('passed') else 'FAILED'} "
                        f"(Confidence: {result.get('confidence')}%)",
                        f"Files: {', '.join(files_found) if files_found else 'none'}",
                        f"Feedback: {feedback}",
                    ]
                ).strip()
            )
            continue

        if attempt_type == "file_upload":
            files_uploaded = result.get("files") or []
            feedback = result.get("feedback") or ""
            commit_sha = result.get("commit_sha") or ""
            repo = result.get("repo") or ""
            entries.append(
                "\n".join(
                    [
                        f"Attempt {index + 1} ({timestamp}):",
                        "Method: File Upload",
                        f"Result: {'PASSED' if result.get('passed') else 'FAILED'} "
                        f"(Confidence: {result.get('confidence')}%)",
                        f"Files: {', '.join(files_uploaded) if files_uploaded else 'none'}",
                        f"Repo: {repo}",
                        f"Commit: {commit_sha[:7] if commit_sha else ''}",
                        f"Feedback: {feedback}",
                    ]
                ).strip()
            )
            continue

        commit_sha = attempt.get("commit_sha") or ""
        commit_message = attempt.get("commit_message") or ""
        issues = result.get("issues") or []
        issues_text = (
            f"Issues: {'; '.join(issues)}" if isinstance(issues, list) and issues else ""
        )
        entries.append(
            "\n".join(
                [
                    f"Attempt {index + 1} ({timestamp}):",
                    f"Commit: {commit_sha[:7]} - {commit_message}",
                    f"Result: {'PASSED' if result.get('passed') else 'FAILED'} "
                    f"(Confidence: {result.get('confidence')}%)",
                    f"Feedback: {result.get('feedback')}",
                    issues_text,
                ]
            ).strip()
        )
    return "\n\nPrevious verification attempts:\n" + "\n---\n".join(entries)


class TaskService:
    @staticmethod
    async def verify_code_with_ai(
        db: AsyncSession,
        *,
        user: AuthCredentials,
        task_id: str | None,
        workspace_id: str | None,
        commit_sha: str,
        repo: str | None,
        task_description: str | None,
    ) -> TaskVerifyResponse:
        task: Task | None = None
        if task_id:
            # Avoid leaking task existence across workspaces:
            # - if the caller provided workspace_id: query by (task_id, workspace_id)
            # - else: query by (task_id, membership for the current user)
            stmt = select(Task).where(Task.id == task_id)
            if workspace_id:
                stmt = stmt.where(Task.workspace_id == workspace_id)
            elif not user.is_super_admin:
                stmt = (
                    stmt.join(
                        WorkspaceMember,
                        WorkspaceMember.workspace_id == Task.workspace_id,
                    ).where(WorkspaceMember.user_id == user.id)
                )
            result = await db.execute(stmt)
            task = result.scalars().first()
            if not task or not task.workspace_id:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND, detail="Task not found"
                )
            workspace_id = str(task.workspace_id)
        elif not workspace_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Workspace ID is required",
            )

        if not user.is_super_admin:
            membership = await WorkspaceMember.fetch_member(db, user.id, workspace_id)
            if not membership:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden"
                )

        repo = repo or (task.github_repo if task else None)
        if not repo:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Repository is required",
            )
        task_description = task_description or (task.description if task else None)
        if not task_description:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Task description is required",
            )

        if task and task.last_ai_verification_at:
            now = datetime.now(timezone.utc)
            if now - task.last_ai_verification_at < timedelta(minutes=30):
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Too many requests",
                )

        git_service = GitProviderService(db)
        trusted_extensions = [
            {"extension_name": ext, "file_limit": TRUSTED_FILE_LIMIT}
            for ext in TRUSTED_EXTENSIONS
        ]
        commit_changes = await git_service.get_commit_files(
            workspace_id,
            commit_sha,
            trusted_extensions,
        )
        commit_meta = await git_service.get_commit_meta(workspace_id, repo, commit_sha)

        prompt = (
            "You are a code reviewer. Verify if the code changes match the task requirements.\n\n"
            "Task Description:\n"
            f"{task_description}\n\n"
            "Current commit being verified:\n"
            f"Commit Message: {commit_meta.get('message')}\n\n"
            "Changed Files:\n"
            f"{commit_changes}\n\n"
            "Analyze if the code properly implements the task. Consider:\n"
            "1. Does the code address the task requirements?\n"
            "2. Is the implementation complete?\n\n"
            "Respond with JSON:\n"
            "{\n"
            '  "passed": true/false,\n'
            '  "confidence": 0-100,\n'
            '  "feedback": "short explanation",\n'
            '  "issues": ["list of the most important issues or empty array"]\n'
            "}"
        )
        system_prompt = (
            "You are a helpful code reviewer. Always respond with valid JSON. Be concise."
        )

        client = AIClient(db)
        parsed_response, raw_response = await client.chat_json(
            action_key="code_verification",
            workspace_id=uuid.UUID(workspace_id),
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": prompt},
            ],
            max_tokens=settings.task_verification_max_tokens,
        )

        if task:
            now = datetime.now(timezone.utc)
            verification_history = (
                list(task.verification_history) if task.verification_history else []
            )
            verification_history.append(
                {
                    "timestamp": now.isoformat(),
                    "commit_sha": commit_sha,
                    "commit_message": commit_meta.get("message"),
                    "commit_author": commit_meta.get("author"),
                    "files_changed": commit_meta.get("filesChanged"),
                    "changes_diff": commit_changes,
                    "result": parsed_response,
                }
            )
            task.ai_verification_context = prompt
            task.ai_full_response = raw_response
            task.verification_history = verification_history
            task.last_ai_verification_at = now
            task.last_ai_verification_by = user.id
            await db.commit()

        return TaskVerifyResponse(
            passed=bool(parsed_response["passed"]),
            confidence=float(parsed_response["confidence"]),
            feedback=str(parsed_response["feedback"]),
            issues=[str(issue) for issue in parsed_response.get("issues") or []],
            commitInfo=commit_meta,
        )
