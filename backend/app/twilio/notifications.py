from __future__ import annotations

import asyncio
import time
import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import settings
from app.db.models.whatsapp_user import WhatsAppUser
from app.db.session import _normalize_database_url
from app.twilio.client import send_whatsapp_message

_engine_by_loop: dict[int, object] = {}
_sessionmaker_by_loop: dict[int, async_sessionmaker[AsyncSession]] = {}

_workspace_locks: dict[str, asyncio.Lock] = {}
_workspace_last_sent: dict[str, float] = {}
_WORKSPACE_DELAY_SECONDS = 5.0


def _get_sessionmaker() -> async_sessionmaker[AsyncSession]:
    loop_id = id(asyncio.get_running_loop())
    sessionmaker = _sessionmaker_by_loop.get(loop_id)
    if sessionmaker:
        return sessionmaker

    database_url = _normalize_database_url(settings.database_url)
    engine = create_async_engine(
        database_url,
        pool_pre_ping=True,
        echo=settings.sql_echo,
        poolclass=NullPool,
    )
    sessionmaker = async_sessionmaker(
        engine,
        expire_on_commit=False,
        class_=AsyncSession,
    )
    _engine_by_loop[loop_id] = engine
    _sessionmaker_by_loop[loop_id] = sessionmaker
    return sessionmaker


async def _throttle_workspace(workspace_id: str) -> None:
    lock = _workspace_locks.get(workspace_id)
    if lock is None:
        lock = asyncio.Lock()
        _workspace_locks[workspace_id] = lock

    async with lock:
        now = time.time()
        last_sent = _workspace_last_sent.get(workspace_id, 0.0)
        wait_for = _WORKSPACE_DELAY_SECONDS - (now - last_sent)
        if wait_for > 0:
            await asyncio.sleep(wait_for)
        _workspace_last_sent[workspace_id] = time.time()


async def _get_whatsapp_user(user_id: uuid.UUID) -> WhatsAppUser | None:
    async with _get_sessionmaker()() as db:
        result = await db.execute(
            select(WhatsAppUser).where(WhatsAppUser.user_id == user_id)
        )
        return result.scalars().first()


async def _send_with_workspace_delay(
    *,
    workspace_id: uuid.UUID,
    to_number: str,
    body: str,
    content_sid: str | None = None,
    content_variables: dict[str, str] | None = None,
) -> bool:
    async def _throttle() -> None:
        await _throttle_workspace(str(workspace_id))

    return await send_whatsapp_message(
        to_number=to_number,
        body=body,
        content_sid=content_sid,
        content_variables=content_variables,
        throttle=_throttle,
    )


async def notify_user_new_task(
    user_id: uuid.UUID,
    task_title: str,
    task_description: str,
) -> bool:
    wa_user = await _get_whatsapp_user(user_id)
    if not wa_user:
        return False

    description_preview = (
        task_description[:300] + "..." if len(task_description) > 300 else task_description
    )
    template_sid = settings.twilio_template_new_task_sid
    if template_sid:
        return await _send_with_workspace_delay(
            workspace_id=wa_user.workspace_id,
            to_number=wa_user.phone_number,
            body="",
            content_sid=template_sid,
            content_variables={
                "1": task_title or "",
                "2": description_preview or "",
            },
        )

    message = (
        "📋 Новая задача!\n\n"
        f"{task_title or ''}\n\n"
        f"{description_preview or ''}\n\n"
        "Откройте SwiftTask для подробностей."
    )

    return await _send_with_workspace_delay(
        workspace_id=wa_user.workspace_id,
        to_number=wa_user.phone_number,
        body=message,
    )


async def notify_task_status_changed(
    user_id: uuid.UUID,
    task_title: str,
    old_status: str,
    new_status: str,
) -> bool:
    wa_user = await _get_whatsapp_user(user_id)
    if not wa_user:
        return False

    template_sid = settings.twilio_template_task_status_sid
    if template_sid:
        return await _send_with_workspace_delay(
            workspace_id=wa_user.workspace_id,
            to_number=wa_user.phone_number,
            body="",
            content_sid=template_sid,
            content_variables={
                "1": task_title or "",
                "2": old_status or "",
                "3": new_status or "",
            },
        )

    status_emoji = {
        "pending": "⏳",
        "in_progress": "🔄",
        "completed": "✅",
    }
    message = (
        "🔔 Статус задачи изменен\n\n"
        f"{task_title or ''}\n\n"
        f"{status_emoji.get(old_status, '📋')} {old_status} → "
        f"{status_emoji.get(new_status, '📋')} {new_status}"
    )

    return await _send_with_workspace_delay(
        workspace_id=wa_user.workspace_id,
        to_number=wa_user.phone_number,
        body=message,
    )


async def notify_admin_task_completed(
    user_id: uuid.UUID,
    task_title: str,
    completed_by: str | None = None,
    task_description: str | None = None,
) -> bool:
    wa_user = await _get_whatsapp_user(user_id)
    if not wa_user:
        return False

    template_sid = settings.twilio_template_task_completed_sid
    if template_sid:
        preview = ""
        if task_description:
            preview = (
                task_description[:300] + "..."
                if len(task_description) > 300
                else task_description
            )
        return await _send_with_workspace_delay(
            workspace_id=wa_user.workspace_id,
            to_number=wa_user.phone_number,
            body="",
            content_sid=template_sid,
            content_variables={
                "1": task_title or "",
                "2": completed_by or "",
                "3": preview or "",
            },
        )

    message_lines = ["✅ Задача завершена", "", task_title or ""]
    if completed_by:
        message_lines.append("")
        message_lines.append(f"Исполнитель: {completed_by}")
    if task_description:
        preview = task_description[:300] + "..." if len(task_description) > 300 else task_description
        message_lines.append("")
        message_lines.append(preview)
    message_lines.append("")
    message_lines.append("Откройте SwiftTask для подробностей.")

    return await _send_with_workspace_delay(
        workspace_id=wa_user.workspace_id,
        to_number=wa_user.phone_number,
        body="\n".join(message_lines),
    )


async def notify_admin_problem_report(
    user_id: uuid.UUID,
    task_title: str,
    reporter_name: str | None,
    summary: str,
    details: str | None = None,
    report_id: str | None = None,
) -> bool:
    wa_user = await _get_whatsapp_user(user_id)
    if not wa_user:
        return False

    template_sid = settings.twilio_template_problem_report_sid
    if template_sid:
        return await _send_with_workspace_delay(
            workspace_id=wa_user.workspace_id,
            to_number=wa_user.phone_number,
            body="",
            content_sid=template_sid,
            content_variables={
                "1": task_title or "",
                "2": reporter_name or "",
                "3": summary or "",
                "4": report_id or "",
            },
        )

    lines = ["⚠️ Проблема по задаче", "", task_title or ""]
    if reporter_name:
        lines.append(f"Исполнитель: {reporter_name}")
    lines.append(f"Причина: {summary}")
    if details:
        lines.append("")
        lines.append(f"Детали: {details}")
    if report_id:
        lines.append("")
        lines.append(f"ID отчета: {report_id}")
    lines.append("")
    lines.append("Ответьте в чате, чтобы решить проблему.")

    return await _send_with_workspace_delay(
        workspace_id=wa_user.workspace_id,
        to_number=wa_user.phone_number,
        body="\n".join(lines),
    )
