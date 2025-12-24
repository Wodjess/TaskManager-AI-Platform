from __future__ import annotations

from datetime import datetime, timezone
from typing import Any
import uuid

from fastapi import HTTPException, status
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.task import Task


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
    task = Task(
        workspace_id=workspace_id,
        assigned_by=assigned_by,
        title=payload["title"],
        description=payload.get("description"),
        assigned_to=payload.get("assigned_to"),
        priority=priority if priority is not None else 5,
        deadline=payload.get("deadline"),
        status="pending",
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
        extra_fields = set(patch.keys()) - {"status"}
        if extra_fields:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only assigned members can update task status",
            )

    now = datetime.now(timezone.utc)
    if "status" in patch:
        status_value = patch["status"]
        if status_value == "completed":
            if patch.get("completed_at") is None:
                patch["completed_at"] = now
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
