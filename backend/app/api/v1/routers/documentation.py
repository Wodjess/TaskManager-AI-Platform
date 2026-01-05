from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_current_user, get_db
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.documentation_embedding import DocumentationEmbedding
from app.db.models.documentation_queue import DocumentationQueue
from app.db.models.documentation_update import DocumentationUpdate
from app.db.models.app_role import AppRole
from app.db.models.workspace_member import WorkspaceMember

router = APIRouter(prefix="/documentation", tags=["documentation"])

ADMIN_ROLES = {AppRole.ADMIN}


class DocumentationQueueDeleteRequest(BaseModel):
    workspace_id: str | None = None
    statuses: list[str]


class DocumentationUpdatePatchRequest(BaseModel):
    workspace_id: str | None = None
    statuses: list[str]
    status: str


def _serialize_embedding(record: DocumentationEmbedding) -> dict[str, Any]:
    return {
        "file_path": record.file_path,
        "content": record.content,
    }


def _serialize_update(record: DocumentationUpdate) -> dict[str, Any]:
    return {
        "id": str(record.id),
        "run_date": record.run_date,
        "files_processed": record.files_processed,
        "files_success": record.files_success,
        "files_error": record.files_error,
        "details": record.details,
        "created_at": record.created_at,
        "status": record.status,
        "total_files": record.total_files,
        "current_file": record.current_file,
    }


def _serialize_queue(record: DocumentationQueue) -> dict[str, Any]:
    return {
        "id": str(record.id),
        "job_id": str(record.job_id),
        "file_path": record.file_path,
        "repo_name": record.repo_name,
        "branch_name": record.branch_name,
        "status": record.status,
        "error_message": record.error_message,
        "created_at": record.created_at,
        "started_at": record.started_at,
        "completed_at": record.completed_at,
    }


async def _ensure_member(
    db: AsyncSession, user: AuthCredentials, workspace_id: str
) -> None:
    if user.is_super_admin:
        return
    membership = await WorkspaceMember.fetch_member(db, user.id, workspace_id)
    if not membership:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")


async def _ensure_admin(
    db: AsyncSession, user: AuthCredentials, workspace_id: str
) -> None:
    if user.is_super_admin:
        return
    membership = await WorkspaceMember.fetch_member(db, user.id, workspace_id)
    if not membership or membership.role not in ADMIN_ROLES:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin required")


@router.get("/embeddings")
async def list_embeddings(
    workspace_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> list[dict[str, Any]]:
    await _ensure_member(db, current_user, workspace_id)

    result = await db.execute(
        select(DocumentationEmbedding)
        .where(DocumentationEmbedding.workspace_id == workspace_id)
        .order_by(DocumentationEmbedding.file_path)
    )
    return [_serialize_embedding(record) for record in result.scalars().all()]


@router.get("/embeddings/count")
async def count_embeddings(
    workspace_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> dict:
    await _ensure_member(db, current_user, workspace_id)

    result = await db.execute(
        select(func.count()).select_from(DocumentationEmbedding).where(
            DocumentationEmbedding.workspace_id == workspace_id
        )
    )
    return {"count": result.scalar() or 0}


@router.get("/updates")
async def list_updates(
    workspace_id: str,
    status: str | None = None,
    limit: int = 50,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> list[dict[str, Any]]:
    await _ensure_admin(db, current_user, workspace_id)

    query = select(DocumentationUpdate).where(
        DocumentationUpdate.workspace_id == workspace_id
    )
    if status:
        statuses = [value.strip() for value in status.split(",") if value.strip()]
        if statuses:
            query = query.where(DocumentationUpdate.status.in_(statuses))
    query = query.order_by(DocumentationUpdate.created_at.desc()).limit(limit)

    result = await db.execute(query)
    return [_serialize_update(record) for record in result.scalars().all()]


@router.get("/queue")
async def list_queue_items(
    workspace_id: str | None = None,
    job_id: str | None = None,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> list[dict[str, Any]]:
    if not workspace_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="workspace_id required")
    await _ensure_admin(db, current_user, workspace_id)

    query = select(DocumentationQueue)
    if workspace_id:
        query = query.where(DocumentationQueue.workspace_id == workspace_id)
    if job_id:
        query = query.where(DocumentationQueue.job_id == job_id)
    query = query.order_by(DocumentationQueue.created_at)

    result = await db.execute(query)
    return [_serialize_queue(record) for record in result.scalars().all()]


@router.delete("/queue")
async def delete_queue_items(
    payload: DocumentationQueueDeleteRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> dict:
    if not payload.workspace_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="workspace_id required")
    await _ensure_admin(db, current_user, payload.workspace_id)

    stmt = delete(DocumentationQueue).where(
        DocumentationQueue.status.in_(payload.statuses),
        DocumentationQueue.workspace_id == payload.workspace_id,
    )

    await db.execute(stmt)
    await db.commit()
    return {"status": "deleted"}


@router.patch("/updates")
async def update_documentation_updates(
    payload: DocumentationUpdatePatchRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> dict:
    if not payload.workspace_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="workspace_id required")
    await _ensure_admin(db, current_user, payload.workspace_id)

    stmt = (
        update(DocumentationUpdate)
        .where(
            DocumentationUpdate.status.in_(payload.statuses),
            DocumentationUpdate.workspace_id == payload.workspace_id,
        )
        .values(status=payload.status)
    )

    await db.execute(stmt)
    await db.commit()
    return {"status": "updated"}
