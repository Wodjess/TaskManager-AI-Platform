from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.schemas.edge_verify_code_with_ai import EdgeVerifyCodeWithAIRequest
from app.schemas.task import TaskVerifyResponse
from app.services.tasks import TaskService

router = APIRouter(prefix="/edge", tags=["edge-ai"])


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


@router.post("/verify-code-with-ai", response_model=TaskVerifyResponse)
async def verify_code_with_ai_edge(
    payload: EdgeVerifyCodeWithAIRequest,
    db: AsyncSession = Depends(get_db),
    request: Request | None = None,
) -> TaskVerifyResponse:
    token = _extract_access_token(request, payload.user_access_token)
    user = await _get_user_from_token(db, token)
    return await TaskService.verify_code_with_ai(
        db,
        user=user,
        task_id=payload.task_id,
        workspace_id=payload.workspace_id,
        commit_sha=payload.commit_sha,
        repo=payload.repo,
        task_description=payload.task_description,
    )
