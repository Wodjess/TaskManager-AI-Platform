import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, get_current_user
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.task import Task
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.task import (
    TaskCreateRequest,
    TaskDeleteRequest,
    TaskGetRequest,
    TaskListRequest,
    TaskResponse,
    TaskUpdateRequest,
    TaskVerifyResponse,
    TaskVerifyCodeRequest,
)
from app.services.ai_client import AIClient
from app.services.git_providers import GitProviderService
from app.services import tasks as tasks_service

router = APIRouter(prefix="/tasks", tags=["tasks"])

ADMIN_ROLES = {"workspace_admin", "admin", "owner"}
TRUSTED_EXTENSIONS = [".py", ".js", ".jsx", ".bsl", ".cs", ".sh"]
TRUSTED_FILE_LIMIT = 50000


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


def _build_history_context(verification_history: list[dict]) -> str:
    if not verification_history:
        return ""
    entries: list[str] = []
    for index, attempt in enumerate(verification_history):
        timestamp = attempt.get("timestamp") or ""
        commit_sha = attempt.get("commit_sha") or ""
        commit_message = attempt.get("commit_message") or ""
        result = attempt.get("result") or {}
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


def _to_response(task: Task) -> TaskResponse:
    return TaskResponse(
        id=str(task.id),
        title=task.title,
        description=task.description,
        assigned_to=str(task.assigned_to) if task.assigned_to else None,
        assigned_by=str(task.assigned_by),
        status=task.status,
        priority=task.priority,
        deadline=task.deadline,
        created_at=task.created_at,
        updated_at=task.updated_at,
        completed_at=task.completed_at,
        workspace_id=str(task.workspace_id) if task.workspace_id else None,
    )


@router.post("/create", response_model=TaskResponse)
async def create_task(
    payload: TaskCreateRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> TaskResponse:
    membership = await WorkspaceMember.fetch_member(
        db, current_user.id, payload.workspace_uuid
    )
    if not membership:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")
    if membership.role not in ADMIN_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only workspace administrators can create tasks",
        )

    task = await tasks_service.create_task(
        db,
        workspace_id=payload.workspace_uuid,
        assigned_by=current_user.id,
        payload=payload.model_dump(exclude={"workspace_uuid", "user_access_token"}),
    )
    return _to_response(task)


@router.post("/list")
async def list_tasks(
    payload: TaskListRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> dict:
    membership = await WorkspaceMember.fetch_member(
        db, current_user.id, payload.workspace_uuid
    )
    if not membership:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")

    is_admin = membership.role in ADMIN_ROLES
    filters = payload.filters.model_dump(exclude_none=True) if payload.filters else {}
    pagination = (
        payload.pagination.model_dump(exclude_none=True)
        if payload.pagination
        else {"limit": 50, "offset": 0}
    )
    sort = (
        payload.sort.model_dump(exclude_none=True)
        if payload.sort
        else {"field": "created_at", "direction": "desc"}
    )

    tasks, total = await tasks_service.list_tasks(
        db,
        workspace_id=payload.workspace_uuid,
        user_id=current_user.id,
        is_admin=is_admin,
        filters=filters,
        pagination=pagination,
        sort=sort,
    )
    return {"total": total, "items": [_to_response(task) for task in tasks]}


@router.post("/get", response_model=TaskResponse)
async def get_task(
    payload: TaskGetRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> TaskResponse:
    membership = await WorkspaceMember.fetch_member(
        db, current_user.id, payload.workspace_uuid
    )
    if not membership:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")

    result = await db.execute(
        select(Task).where(
            Task.id == payload.task_id, Task.workspace_id == payload.workspace_uuid
        )
    )
    task = result.scalars().first()
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")

    if membership.role not in ADMIN_ROLES and task.assigned_to != current_user.id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")

    return _to_response(task)


@router.post("/update", response_model=TaskResponse)
async def update_task(
    payload: TaskUpdateRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> TaskResponse:
    membership = await WorkspaceMember.fetch_member(
        db, current_user.id, payload.workspace_uuid
    )
    if not membership:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")

    patch = payload.patch.model_dump(exclude_unset=True)
    task = await tasks_service.update_task(
        db,
        workspace_id=payload.workspace_uuid,
        task_id=payload.task_id,
        user_id=current_user.id,
        is_admin=membership.role in ADMIN_ROLES,
        patch=patch,
    )
    return _to_response(task)


@router.post("/delete")
async def delete_task(
    payload: TaskDeleteRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> dict:
    membership = await WorkspaceMember.fetch_member(
        db, current_user.id, payload.workspace_uuid
    )
    if not membership:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")
    if membership.role not in ADMIN_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only workspace administrators can delete tasks",
        )

    await tasks_service.delete_task(
        db, workspace_id=payload.workspace_uuid, task_id=payload.task_id
    )
    return {"status": "deleted"}


@router.post("/verify-code-with-ai", response_model=TaskVerifyResponse)
async def verify_code_with_ai(
    payload: TaskVerifyCodeRequest,
    db: AsyncSession = Depends(get_db),
) -> TaskVerifyResponse:
    user = await _get_user_from_token(db, payload.user_access_token)

    task: Task | None = None
    workspace_id = payload.workspace_uuid
    if payload.task_id:
        result = await db.execute(select(Task).where(Task.id == payload.task_id))
        task = result.scalars().first()
        if not task:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Task not found"
            )
        if not task.workspace_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Workspace ID is required",
            )
        workspace_id = str(task.workspace_id)
    elif not workspace_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Workspace ID is required",
        )

    membership = await WorkspaceMember.fetch_member(db, user.id, workspace_id)
    if not membership:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")

    repo = payload.repo or (task.github_repo if task else None)
    if not repo:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Repository is required",
        )
    task_description = payload.task_description or (task.description if task else None)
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
        payload.commit_sha,
        trusted_extensions,
    )
    commit_meta = await git_service.get_commit_meta(
        workspace_id, repo, payload.commit_sha
    )

    history_context = _build_history_context(task.verification_history if task else [])

    prompt = (
        "You are a code reviewer. Verify if the code changes match the task requirements.\n\n"
        "Task Description:\n"
        f"{task_description}\n"
        f"{history_context}\n\n"
        "Current commit being verified:\n"
        f"Commit Message: {commit_meta.get('message')}\n\n"
        "Changed Files:\n"
        f"{commit_changes}\n\n"
        "Analyze if the code properly implements the task. Consider:\n"
        "1. Does the code address the task requirements?\n"
        "2. Is the implementation complete?\n"
        "3. IMPORTANT: Consider all previous verification attempts.\n\n"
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
        max_tokens=10100,
    )

    if task:
        now = datetime.now(timezone.utc)
        verification_history = (
            list(task.verification_history) if task.verification_history else []
        )
        verification_history.append(
            {
                "timestamp": now.isoformat(),
                "commit_sha": payload.commit_sha,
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
