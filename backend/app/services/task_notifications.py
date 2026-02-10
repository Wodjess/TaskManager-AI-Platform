from __future__ import annotations

import logging
import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.app_role import AppRole
from app.db.models.profile import Profile
from app.db.models.workspace_member import WorkspaceMember
from app.db.session import SessionLocal
from app.services.push_notifications import send_push_notification
from app.telegram.notifications import notify_admin_task_completed
from app.twilio.notifications import notify_admin_task_completed as notify_admin_task_completed_whatsapp

logger = logging.getLogger(__name__)
ADMIN_ROLES = (AppRole.ADMIN,)


async def _get_workspace_admin_ids(
    db: AsyncSession, workspace_id: str
) -> list[uuid.UUID]:
    result = await db.execute(
        select(WorkspaceMember.user_id)
        .where(WorkspaceMember.workspace_id == workspace_id)
        .where(WorkspaceMember.role.in_(ADMIN_ROLES))
    )
    return list(result.scalars().all())


async def _get_user_display_name(
    db: AsyncSession, user_id: uuid.UUID
) -> str | None:
    result = await db.execute(
        select(Profile.full_name, Profile.username).where(Profile.user_id == user_id)
    )
    row = result.first()
    if not row:
        return None
    full_name, username = row
    return full_name or username


def _build_push_body(task_title: str, completed_by: str | None) -> str:
    base = task_title.strip() if task_title else ""
    if completed_by:
        base = f"{base} — {completed_by}" if base else completed_by
    if len(base) > 140:
        return base[:137] + "..."
    return base or "Задача завершена"


async def notify_admins_task_completed(
    *,
    db: AsyncSession,
    workspace_id: str,
    task_id: str,
    task_title: str,
    task_description: str | None = None,
    completed_by_user_id: uuid.UUID | None = None,
) -> None:
    admin_ids = await _get_workspace_admin_ids(db, workspace_id)
    if not admin_ids:
        logger.debug("No admins found for workspace %s", workspace_id)
        return

    completed_by_name = None
    if completed_by_user_id:
        try:
            completed_by_name = await _get_user_display_name(db, completed_by_user_id)
        except Exception as exc:
            logger.debug("Failed to resolve executor name: %s", exc)

    push_title = "✅ Задача завершена"
    push_body = _build_push_body(task_title, completed_by_name)
    push_url = f"/tasks?task={task_id}"
    push_tag = f"task-completed-{task_id}"

    for admin_id in admin_ids:
        try:
            await send_push_notification(
                db=db,
                user_id=admin_id,
                title=push_title,
                body=push_body,
                url=push_url,
                tag=push_tag,
            )
        except Exception as exc:
            logger.warning(
                "Failed to send completion push to admin %s: %s", admin_id, exc
            )

        try:
            await notify_admin_task_completed(
                user_id=admin_id,
                task_title=task_title,
                completed_by=completed_by_name,
                task_description=task_description or "",
            )
        except Exception as exc:
            logger.warning(
                "Failed to send completion Telegram to admin %s: %s", admin_id, exc
            )

        try:
            await notify_admin_task_completed_whatsapp(
                user_id=admin_id,
                task_title=task_title,
                completed_by=completed_by_name,
                task_description=task_description or "",
            )
        except Exception as exc:
            logger.warning(
                "Failed to send completion WhatsApp to admin %s: %s", admin_id, exc
            )


async def notify_admins_task_completed_bg(
    *,
    workspace_id: str,
    task_id: str,
    task_title: str,
    task_description: str | None = None,
    completed_by_user_id: uuid.UUID | None = None,
) -> None:
    try:
        async with SessionLocal() as db:
            await notify_admins_task_completed(
                db=db,
                workspace_id=workspace_id,
                task_id=task_id,
                task_title=task_title,
                task_description=task_description,
                completed_by_user_id=completed_by_user_id,
            )
    except Exception as exc:
        logger.warning("Background completion notification error: %s", exc)
