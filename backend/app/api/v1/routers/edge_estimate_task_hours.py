from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.user_role import UserRole
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.edge_estimate_task_hours import (
    EdgeEstimateTaskHoursRequest,
    EdgeEstimateTaskHoursResponse,
)
from app.services.ai_client import AIClient

router = APIRouter(prefix="/edge", tags=["edge-ai"])

ACTION_KEY = "task_hours_estimation"

FEW_SHOT_EXAMPLE = """Пример оценки:
Задача: Создать микросервис для отслеживания просрочки товаров с интеграцией внешних API, FEFO-алгоритмом, кэшированием и тестами.
Оценка: 18 часов (API интеграции: 4ч, нормализация данных: 5ч, кэш: 4ч, FEFO-алгоритм: 6ч, тесты: 3ч)"""

SYSTEM_PROMPT = (
    "Ты эксперт по оценке времени выполнения задач. Твоя задача - проанализировать задачу "
    "и оценить, сколько часов потребуется специалисту для её выполнения.\n\n"
    "Учитывай:\n"
    "- Сложность задачи\n"
    "- Необходимые технические навыки\n"
    "- Возможные подзадачи\n"
    "- Тестирование и отладку\n"
    "- Документирование (если требуется)\n\n"
    "Специалист работает эффективно и использует AI-инструменты для ускорения разработки.\n\n"
    f"{FEW_SHOT_EXAMPLE}"
)


def _build_user_prompt(task_description: str) -> str:
    return (
        "Оцени время выполнения этой задачи:\n"
        f"Описание: {task_description}\n\n"
        'Ответь в формате JSON: {"hours": <число>}."
    )


def _parse_hours(payload: dict) -> float:
    hours = payload.get("hours")
    if isinstance(hours, (int, float)):
        return float(hours)
    if isinstance(hours, str):
        try:
            return float(hours.replace(",", "."))
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Invalid AI response",
            ) from exc
    raise HTTPException(
        status_code=status.HTTP_502_BAD_GATEWAY,
        detail="Invalid AI response",
    )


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
    role = await UserRole.fetch_primary_role(db, user.id)
    if role != "super_admin":
        membership = await WorkspaceMember.fetch_member(
            db, user.id, str(resolved_workspace_id)
        )
        if not membership:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="User is not part of the workspace",
            )
    return user, str(resolved_workspace_id)


@router.post(
    "/estimate-task-hours",
    response_model=EdgeEstimateTaskHoursResponse,
)
async def estimate_task_hours(
    payload: EdgeEstimateTaskHoursRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeEstimateTaskHoursResponse:
    if not payload.task_description:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Task description is required",
        )

    _, workspace_id = await _resolve_workspace_id(db, request, payload.workspace_id)
    try:
        workspace_uuid = uuid.UUID(workspace_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid workspace ID",
        ) from exc

    client = AIClient(db)
    try:
        response_payload = await client.chat_json_payload(
            action_key=ACTION_KEY,
            workspace_id=workspace_uuid,
            messages=[
                {"role": "system", "content": SYSTEM_PROMPT},
                {
                    "role": "user",
                    "content": _build_user_prompt(payload.task_description),
                },
            ],
            max_tokens=1000,
        )
    except HTTPException as exc:
        if exc.status_code == status.HTTP_404_NOT_FOUND and "Secret" in str(exc.detail):
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Provider API key not configured",
            ) from exc
        raise

    hours = _parse_hours(response_payload)
    return EdgeEstimateTaskHoursResponse(hours=hours, taskId=payload.task_id)
