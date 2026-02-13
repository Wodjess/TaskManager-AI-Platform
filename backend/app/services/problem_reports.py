from __future__ import annotations

import logging
import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.db.models.app_role import AppRole
from app.db.models.problem_report import ProblemReport
from app.db.models.profile import Profile
from app.db.models.task import Task
from app.db.models.workspace_member import WorkspaceMember
from app.services.push_notifications import send_push_notification
from app.telegram.notifications import (
    notify_admin_problem_report,
    delete_admin_problem_message,
)
from app.twilio.notifications import (
    notify_admin_problem_report as notify_admin_problem_report_whatsapp,
)

logger = logging.getLogger(__name__)

# NOTE: DB enum app_role may not include workspace_admin in some environments.
# Keep report routing limited to admin to avoid enum mismatch errors.
REPORT_ADMIN_ROLES = (AppRole.ADMIN,)


def _display_name(full_name: str | None, username: str | None) -> str | None:
    if full_name:
        return full_name
    if username:
        return username
    return None


def _admin_option_label(
    full_name: str | None, username: str | None, user_id: uuid.UUID
) -> str:
    if full_name and username:
        return f"{full_name} (@{username})"
    if full_name:
        return full_name
    if username:
        return f"@{username}"
    return str(user_id)


def _normalize_admin_hint(text: str) -> str:
    cleaned = " ".join(text.strip().lstrip("@").split())
    return cleaned.casefold()


async def _list_workspace_admins(
    db: AsyncSession, workspace_id: uuid.UUID
) -> list[dict[str, Any]]:
    stmt = (
        select(
            WorkspaceMember.user_id,
            WorkspaceMember.created_at,
            Profile.full_name,
            Profile.username,
        )
        .outerjoin(Profile, Profile.user_id == WorkspaceMember.user_id)
        .where(WorkspaceMember.workspace_id == workspace_id)
        .where(WorkspaceMember.role.in_(REPORT_ADMIN_ROLES))
        .order_by(WorkspaceMember.created_at.asc())
    )
    result = await db.execute(stmt)
    admins: list[dict[str, Any]] = []
    for row in result.all():
        user_id, _created_at, full_name, username = row
        names = []
        if full_name:
            names.append(_normalize_admin_hint(full_name))
        if username:
            names.append(_normalize_admin_hint(username))
        admins.append(
            {
                "user_id": user_id,
                "full_name": full_name,
                "username": username,
                "names": names,
                "label": _admin_option_label(full_name, username, user_id),
            }
        )
    return admins


async def resolve_admin_for_report(
    db: AsyncSession, workspace_id: uuid.UUID, admin_hint: str
) -> tuple[uuid.UUID | None, str | None, list[str] | None]:
    if not admin_hint or not admin_hint.strip():
        return None, None, None

    cleaned_hint = admin_hint.strip()
    try:
        admin_uuid = uuid.UUID(cleaned_hint)
    except ValueError:
        admin_uuid = None

    if admin_uuid:
        stmt = select(WorkspaceMember.user_id).where(
            WorkspaceMember.workspace_id == workspace_id,
            WorkspaceMember.role.in_(REPORT_ADMIN_ROLES),
            WorkspaceMember.user_id == admin_uuid,
        )
        result = await db.execute(stmt)
        if result.scalar():
            return admin_uuid, None, None

    admins = await _list_workspace_admins(db, workspace_id)
    if not admins:
        return None, "В этом рабочем пространстве нет администраторов.", None

    normalized = _normalize_admin_hint(cleaned_hint)
    if not normalized:
        return None, None, None

    exact_matches = [
        admin for admin in admins if normalized in admin.get("names", [])
    ]
    if len(exact_matches) == 1:
        return exact_matches[0]["user_id"], None, None
    if len(exact_matches) > 1:
        return (
            None,
            "Найдено несколько администраторов с таким именем.",
            [admin["label"] for admin in exact_matches],
        )

    if len(normalized) >= 3:
        partial_matches = [
            admin
            for admin in admins
            if any(normalized in name for name in admin.get("names", []))
        ]
        if len(partial_matches) == 1:
            return partial_matches[0]["user_id"], None, None
        if len(partial_matches) > 1:
            return (
                None,
                "Найдено несколько администраторов, уточните имя.",
                [admin["label"] for admin in partial_matches],
            )

    return (
        None,
        "Администратор не найден.",
        [admin["label"] for admin in admins],
    )


async def select_admin_for_report(
    db: AsyncSession, workspace_id: uuid.UUID
) -> uuid.UUID | None:
    admin_subq = (
        select(WorkspaceMember.user_id, WorkspaceMember.created_at)
        .where(WorkspaceMember.workspace_id == workspace_id)
        .where(WorkspaceMember.role.in_(REPORT_ADMIN_ROLES))
        .subquery()
    )

    counts_subq = (
        select(
            ProblemReport.assigned_admin_id.label("admin_id"),
            func.count().label("open_count"),
        )
        .where(ProblemReport.workspace_id == workspace_id)
        .where(ProblemReport.status == "open")
        .group_by(ProblemReport.assigned_admin_id)
        .subquery()
    )

    stmt = (
        select(
            admin_subq.c.user_id,
            func.coalesce(counts_subq.c.open_count, 0).label("open_count"),
            admin_subq.c.created_at,
        )
        .outerjoin(
            counts_subq, counts_subq.c.admin_id == admin_subq.c.user_id
        )
        .order_by(func.coalesce(counts_subq.c.open_count, 0).asc(), admin_subq.c.created_at.asc())
        .limit(1)
    )

    result = await db.execute(stmt)
    row = result.first()
    if not row:
        return None
    return row[0]


async def create_problem_report(
    *,
    db: AsyncSession,
    workspace_id: str,
    task: Task,
    reporter_id: uuid.UUID,
    summary: str,
    details: str | None,
    assigned_admin_id: uuid.UUID | None = None,
    payload: dict | None = None,
) -> tuple[ProblemReport, str | None]:
    workspace_uuid = uuid.UUID(workspace_id)

    if assigned_admin_id is None:
        assigned_admin_id = await select_admin_for_report(db, workspace_uuid)
        if assigned_admin_id is None:
            assigned_admin_id = task.assigned_by

    report = ProblemReport(
        workspace_id=workspace_uuid,
        task_id=task.id,
        reporter_id=reporter_id,
        assigned_admin_id=assigned_admin_id,
        status="open",
        summary=summary.strip(),
        details=(details or "").strip() or None,
        payload=payload,
        created_at=datetime.now(timezone.utc),
    )
    db.add(report)
    await db.commit()
    await db.refresh(report)

    reporter_profile = None
    admin_profile = None
    try:
        reporter_profile = (
            await db.execute(select(Profile).where(Profile.user_id == reporter_id))
        ).scalars().first()
    except Exception:
        reporter_profile = None
    try:
        admin_profile = (
            await db.execute(select(Profile).where(Profile.user_id == assigned_admin_id))
        ).scalars().first()
    except Exception:
        admin_profile = None

    reporter_name = _display_name(
        reporter_profile.full_name if reporter_profile else None,
        reporter_profile.username if reporter_profile else None,
    )
    admin_name = _display_name(
        admin_profile.full_name if admin_profile else None,
        admin_profile.username if admin_profile else None,
    )

    # Push notification (web)
    try:
        title = "⚠️ Проблема по задаче"
        body = summary.strip()[:140] if summary else "Новая проблема"
        url = f"/tasks?task={task.id}"
        tag = f"problem-report-{report.id}"
        await send_push_notification(
            db=db,
            user_id=assigned_admin_id,
            title=title,
            body=body,
            url=url,
            tag=tag,
        )
    except Exception as exc:
        logger.debug("Failed to send problem report push: %s", exc)

    # Telegram notification
    try:
        telegram_id, message_id = await notify_admin_problem_report(
            user_id=assigned_admin_id,
            task_title=task.title,
            reporter_name=reporter_name,
            summary=summary,
            details=details,
            report_id=str(report.id),
        )
        if telegram_id and message_id:
            report.telegram_chat_id = telegram_id
            report.telegram_message_id = message_id
            await db.commit()
    except Exception as exc:
        logger.debug("Failed to send problem report telegram: %s", exc)

    # WhatsApp notification
    try:
        await notify_admin_problem_report_whatsapp(
            user_id=assigned_admin_id,
            task_title=task.title,
            reporter_name=reporter_name,
            summary=summary,
            details=details,
            report_id=str(report.id),
        )
    except Exception as exc:
        logger.debug("Failed to send problem report WhatsApp: %s", exc)

    return report, admin_name


async def list_open_reports(
    *,
    db: AsyncSession,
    workspace_id: str,
    admin_id: uuid.UUID | None = None,
) -> list[dict[str, Any]]:
    workspace_uuid = uuid.UUID(workspace_id)
    reporter_profile = aliased(Profile)
    admin_profile = aliased(Profile)

    stmt = (
        select(
            ProblemReport,
            Task.title,
            Task.deadline,
            reporter_profile.full_name,
            reporter_profile.username,
            admin_profile.full_name,
            admin_profile.username,
        )
        .join(Task, Task.id == ProblemReport.task_id)
        .outerjoin(reporter_profile, reporter_profile.user_id == ProblemReport.reporter_id)
        .outerjoin(admin_profile, admin_profile.user_id == ProblemReport.assigned_admin_id)
        .where(ProblemReport.workspace_id == workspace_uuid)
        .where(ProblemReport.status == "open")
        .order_by(ProblemReport.created_at.asc())
    )

    if admin_id:
        stmt = stmt.where(ProblemReport.assigned_admin_id == admin_id)

    result = await db.execute(stmt)
    rows = result.all()

    reports: list[dict[str, Any]] = []
    for row in rows:
        report: ProblemReport = row[0]
        task_title = row[1]
        task_deadline = row[2]
        reporter_full, reporter_username = row[3], row[4]
        admin_full, admin_username = row[5], row[6]
        reports.append(
            {
                "id": str(report.id),
                "task_id": str(report.task_id),
                "task_title": task_title,
                "task_deadline": task_deadline,
                "reporter_id": str(report.reporter_id),
                "reporter_name": _display_name(reporter_full, reporter_username),
                "assigned_admin_id": str(report.assigned_admin_id),
                "assigned_admin_name": _display_name(admin_full, admin_username),
                "summary": report.summary,
                "details": report.details,
                "status": report.status,
                "created_at": report.created_at,
                "resolved_at": report.resolved_at,
                "resolution_note": report.resolution_note,
            }
        )

    return reports


async def resolve_problem_report(
    *,
    db: AsyncSession,
    report_id: str,
    resolver_id: uuid.UUID,
    resolution_note: str | None = None,
) -> ProblemReport | None:
    try:
        report_uuid = uuid.UUID(report_id)
    except ValueError:
        return None

    result = await db.execute(
        select(ProblemReport).where(ProblemReport.id == report_uuid)
    )
    report = result.scalars().first()
    if not report:
        return None

    if report.status == "resolved":
        return report

    report.status = "resolved"
    report.resolved_at = datetime.now(timezone.utc)
    report.resolved_by = resolver_id
    report.resolution_note = (resolution_note or "").strip() or None
    await db.commit()

    if report.telegram_chat_id and report.telegram_message_id:
        try:
            await delete_admin_problem_message(
                report.telegram_chat_id, report.telegram_message_id
            )
        except Exception as exc:
            logger.debug("Failed to delete telegram problem message: %s", exc)

    return report
