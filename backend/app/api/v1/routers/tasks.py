from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, get_current_user
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.task import Task
from app.db.models.app_role import AppRole
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.task import (
    TaskCreateRequest,
    TaskDeleteRequest,
    TaskGetRequest,
    TaskListRequest,
    TaskResponse,
    TaskToggleCheckboxRequest,
    TaskUpdateRequest,
    TaskVerifyResponse,
    TaskVerifyCodeRequest,
)
from app.services import tasks as tasks_service
from app.services.tasks import TaskService

router = APIRouter(prefix="/tasks", tags=["tasks"])

ADMIN_ROLES = {AppRole.ADMIN}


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
        estimated_hours=task.estimated_hours,
        canvas_nodes=task.canvas_nodes,
        canvas_edges=task.canvas_edges,
        github_repo=task.github_repo,
        branch=task.branch,
        commit_sha=task.commit_sha,
        code_review_passed=task.code_review_passed,
        last_ai_verification_at=task.last_ai_verification_at,
        last_ai_verification_by=str(task.last_ai_verification_by)
        if task.last_ai_verification_by
        else None,
        ai_reasoning_summary=task.ai_reasoning_summary,
        ai_verification_context=task.ai_verification_context,
        ai_full_response=task.ai_full_response,
        verification_history=task.verification_history,
        started_at=task.started_at,
        estimate_on_completion=task.estimate_on_completion,
    )


@router.post("/create", response_model=TaskResponse)
async def create_task(
    payload: TaskCreateRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> TaskResponse:
    from app.services.push_notifications import send_new_task_notification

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
        payload=payload.model_dump(exclude={"workspace_uuid"}),
    )

    # Send push notification to assigned user if task is assigned
    if task.assigned_to and task.assigned_to != current_user.id:
        try:
            await send_new_task_notification(
                db=db,
                user_id=task.assigned_to,
                task_title=task.title,
                task_id=str(task.id),
            )
        except Exception as e:
            # Don't fail task creation if notification fails
            import logging
            logging.getLogger(__name__).warning(f"Failed to send push notification: {e}")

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


@router.post("/toggle-checkbox", response_model=TaskResponse)
async def toggle_checkbox(
    payload: TaskToggleCheckboxRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> TaskResponse:
    """Toggle a checkbox in task description.
    
    Allowed for assigned user or workspace admin.
    """
    task = await tasks_service.toggle_checkbox(
        db,
        workspace_id=payload.workspace_uuid,
        task_id=payload.task_id,
        user_id=current_user.id,
        checkbox_index=payload.checkbox_index,
        checked=payload.checked,
    )
    return _to_response(task)


@router.post("/verify-code-with-ai", response_model=TaskVerifyResponse)
async def verify_code_with_ai(
    payload: TaskVerifyCodeRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> TaskVerifyResponse:
    return await TaskService.verify_code_with_ai(
        db,
        user=current_user,
        task_id=payload.task_id,
        workspace_id=payload.workspace_uuid,
        commit_sha=payload.commit_sha,
        repo=payload.repo,
        task_description=payload.task_description,
    )
