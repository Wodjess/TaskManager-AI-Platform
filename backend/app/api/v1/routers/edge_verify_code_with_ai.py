from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, get_current_user
from app.db.models.auth_credentials import AuthCredentials
from app.schemas.edge_verify_code_with_ai import EdgeVerifyCodeWithAIRequest
from app.schemas.task import TaskVerifyResponse
from app.services.tasks import TaskService

router = APIRouter(prefix="/edge", tags=["edge-ai"])


@router.post("/verify-code-with-ai", response_model=TaskVerifyResponse)
async def verify_code_with_ai_edge(
    payload: EdgeVerifyCodeWithAIRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> TaskVerifyResponse:
    # SEC-005: access token must be supplied via Authorization: Bearer <jwt>
    return await TaskService.verify_code_with_ai(
        db,
        user=current_user,
        task_id=payload.task_id,
        workspace_id=payload.workspace_id,
        commit_sha=payload.commit_sha,
        repo=payload.repo,
        task_description=payload.task_description,
    )
