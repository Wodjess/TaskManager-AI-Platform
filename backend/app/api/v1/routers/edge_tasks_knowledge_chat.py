from __future__ import annotations

import uuid
from datetime import datetime, time, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.profile import Profile
from app.db.models.task import Task
from app.db.models.user_role import UserRole
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.edge_tasks_knowledge_chat import (
    EdgeTasksKnowledgeChatRequest,
    EdgeTasksKnowledgeChatResponse,
)
from app.services.ai_client import AIClient

router = APIRouter(prefix="/edge", tags=["edge-ai"])

MAX_TASKS_CONTEXT = 100

ACTION_KEY = "tasks_knowledge_chat"
MAX_TOKENS = 4000


def _format_profile(profile_data: dict | None) -> str:
    if not profile_data:
        return "Unknown"
    full_name = profile_data.get("full_name")
    username = profile_data.get("username")
    if full_name and username:
        return f"{full_name} ({username})"
    return full_name or username or "Unknown"


def _parse_date(value: str, end_of_day: bool) -> datetime:
    try:
        parsed_date = datetime.fromisoformat(value).date()
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid date format",
        ) from exc
    time_value = time(23, 59, 59) if end_of_day else time(0, 0, 0)
    return datetime.combine(parsed_date, time_value, tzinfo=timezone.utc)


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


def _build_system_prompt(tasks_context: str) -> str:
    return (
        "Ты - ассистент для администраторов системы управления задачами. "
        "Твоя роль - помогать администраторам находить информацию о задачах и работе "
        "сотрудников.\n\n"
        "У тебя есть доступ ко всем задачам в системе. Отвечай на вопросы "
        "администраторов точно и информативно.\n\n"
        "КОНТЕКСТ ЗАДАЧ:\n"
        f"(Показаны до {MAX_TASKS_CONTEXT} задач, отсортированных по created_at убыванию)\n"
        f"{tasks_context}\n\n"
        "ИНСТРУКЦИИ:\n"
        "- Отвечай на русском языке\n"
        "- Будь конкретным и точным\n"
        "- Используй данные из задач для обоснования ответов\n"
        '- Если спрашивают "кто делал X", найди задачи, связанные с темой X\n'
        "- Помогай вспомнить детали прошлых задач и решений\n"
        "- Если не можешь найти информацию, честно об этом скажи"
    )


@router.post(
    "/tasks-knowledge-chat",
    response_model=EdgeTasksKnowledgeChatResponse,
)
async def tasks_knowledge_chat(
    payload: EdgeTasksKnowledgeChatRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeTasksKnowledgeChatResponse:
    if not payload.question.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Question is required",
        )

    _, workspace_id = await _resolve_workspace_id(db, request, payload.workspace_id)
    try:
        workspace_uuid = uuid.UUID(workspace_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid workspace ID",
        ) from exc

    query = select(Task).where(Task.workspace_id == workspace_uuid)
    if payload.start_date:
        query = query.where(Task.created_at >= _parse_date(payload.start_date, False))
    if payload.end_date:
        query = query.where(Task.created_at <= _parse_date(payload.end_date, True))
    query = query.order_by(Task.created_at.desc()).limit(MAX_TASKS_CONTEXT)

    result = await db.execute(query)
    tasks = result.scalars().all()

    member_ids_result = await db.execute(
        select(WorkspaceMember.user_id).where(
            WorkspaceMember.workspace_id == workspace_uuid
        )
    )
    member_user_ids = list(member_ids_result.scalars().all())

    profiles_map: dict[str, dict[str, str | None]] = {}
    if member_user_ids:
        profiles_result = await db.execute(
            select(Profile).where(Profile.user_id.in_(member_user_ids))
        )
        for profile in profiles_result.scalars().all():
            profiles_map[str(profile.user_id)] = {
                "username": profile.username or "Unknown",
                "full_name": profile.full_name or None,
            }

    tasks_context = "\n---\n".join(
        [
            "\n".join(
                [
                    f"Задача {idx + 1}:",
                    f"- Название: {task.title}",
                    f"- Описание: {task.description or 'Нет описания'}",
                    "- Статус: Выполнено! Теперь описание таска - это документация "
                    "по работе сервисов, которые в описании описаны",
                    f"- Исполнитель: {_format_profile(profiles_map.get(str(task.assigned_to)))}"
                    if task.assigned_to
                    else "- Исполнитель: Не назначен",
                    f"- Постановщик: {_format_profile(profiles_map.get(str(task.assigned_by)))}",
                    (
                        "- Контекст верификации AI:\n"
                        f"{task.ai_verification_context}"
                    )
                    if task.ai_verification_context
                    else "",
                ]
            ).strip()
            for idx, task in enumerate(tasks)
        ]
    )

    messages = [
        {"role": "system", "content": _build_system_prompt(tasks_context)},
        *[
            {"role": item.role, "content": item.content}
            for item in (payload.chat_history or [])
        ],
        {"role": "user", "content": payload.question},
    ]

    client = AIClient(db)
    try:
        answer = await client.chat(
            action_key=ACTION_KEY,
            workspace_id=workspace_uuid,
            messages=messages,
            max_tokens=MAX_TOKENS,
        )
    except HTTPException as exc:
        if exc.status_code == status.HTTP_404_NOT_FOUND and "Secret" in str(exc.detail):
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Provider API key not configured",
            ) from exc
        raise

    if not answer:
        answer = "Не удалось получить ответ"
    return EdgeTasksKnowledgeChatResponse(answer=answer)
