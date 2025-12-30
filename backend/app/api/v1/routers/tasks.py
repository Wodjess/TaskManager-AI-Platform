from fastapi import APIRouter, Depends, HTTPException, Request, status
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
from app.services import tasks as tasks_service
from app.services.tasks import TaskService

router = APIRouter(prefix="/tasks", tags=["tasks"])

ADMIN_ROLES = {"workspace_admin", "admin", "owner"}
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


def _extract_access_token(request: Request | None, fallback_token: str | None) -> str:
    auth_header = request.headers.get("Authorization") if request else None
    if auth_header:
        token = auth_header.removeprefix("Bearer ").strip()
        if token:
            return token
    if fallback_token:
        return fallback_token
    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized"
    )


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
    request: Request | None = None,
) -> TaskVerifyResponse:
    token = _extract_access_token(request, payload.user_access_token)
    user = await _get_user_from_token(db, token)
    return await TaskService.verify_code_with_ai(
        db,
        user=user,
        task_id=payload.task_id,
        workspace_id=payload.workspace_uuid,
        commit_sha=payload.commit_sha,
        repo=payload.repo,
        task_description=payload.task_description,
    )
