"""
Work reminder scheduler endpoint.
Sends push notifications to non-admin users at 19:00 in their timezone.
"""

import logging
from datetime import datetime

from fastapi import APIRouter, Depends
from pytz import timezone as pytz_timezone, UTC
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, require_cron_secret
from app.db.models.app_role import AppRole
from app.db.models.profile import Profile
from app.db.models.push_subscription import PushSubscription
from app.db.models.user_role import UserRole
from app.schemas.edge_work_reminder_scheduler import EdgeWorkReminderSchedulerResponse
from app.services.push_notifications import send_push_notification

logger = logging.getLogger(__name__)

router = APIRouter()


async def get_non_admin_users_for_reminder(
    db: AsyncSession, target_hour: int = 19
) -> list[tuple]:
    """
    Get users who:
    1. Are NOT admins or super_admins
    2. Have push subscriptions
    3. Current time in their timezone is the target hour (e.g., 19:00)
    
    Returns list of (user_id, timezone) tuples.
    """
    now_utc = datetime.now(UTC)
    
    # Get all profiles with push subscriptions
    stmt = (
        select(Profile.user_id, Profile.timezone)
        .join(PushSubscription, PushSubscription.user_id == Profile.user_id)
        .distinct()
    )
    result = await db.execute(stmt)
    profiles_with_push = result.all()
    
    # Get all admin user_ids (admin role in any workspace)
    admin_stmt = select(UserRole.user_id).where(
        UserRole.role.in_([AppRole.ADMIN])
    ).distinct()
    admin_result = await db.execute(admin_stmt)
    admin_user_ids = {row[0] for row in admin_result.all()}
    
    # Filter: non-admin users where it's target_hour in their timezone
    users_to_notify = []
    
    for user_id, user_timezone in profiles_with_push:
        # Skip admins
        if user_id in admin_user_ids:
            continue
        
        try:
            tz = pytz_timezone(user_timezone or "Europe/Moscow")
            local_time = now_utc.astimezone(tz)
            
            # Check if it's the target hour (e.g., 19:xx)
            if local_time.hour == target_hour:
                users_to_notify.append((user_id, user_timezone))
        except Exception as e:
            logger.warning(f"Invalid timezone '{user_timezone}' for user {user_id}: {e}")
            continue
    
    return users_to_notify


@router.post(
    "/edge/work-reminder-scheduler",
    response_model=EdgeWorkReminderSchedulerResponse,
)
async def work_reminder_scheduler(
    db: AsyncSession = Depends(get_db),
    _: None = Depends(require_cron_secret),
) -> EdgeWorkReminderSchedulerResponse:
    """
    Send work reminder push notifications to non-admin users at 19:00 their local time.
    This endpoint should be called every hour by the scheduler.
    """
    logger.info("Work reminder scheduler started")
    
    errors: list[str] = []
    notifications_sent = 0
    
    try:
        users_to_notify = await get_non_admin_users_for_reminder(db, target_hour=19)
        logger.info(f"Found {len(users_to_notify)} users to notify")
        
        for user_id, user_tz in users_to_notify:
            try:
                sent = await send_push_notification(
                    db=db,
                    user_id=user_id,
                    title="Кажется уже вечер...",
                    body="Не забудьте загрузить свою работу на сервер, а то аналитика посчитается неправильно🫶🏻",
                    url="/tasks",
                    tag="work-reminder",
                )
                notifications_sent += sent
                if sent > 0:
                    logger.info(f"Sent reminder to user {user_id} (tz: {user_tz})")
            except Exception as e:
                error_msg = f"Failed to send notification to user {user_id}: {e}"
                logger.error(error_msg)
                errors.append(error_msg)
        
        return EdgeWorkReminderSchedulerResponse(
            success=True,
            message=f"Work reminder scheduler completed. Sent {notifications_sent} notifications.",
            notifications_sent=notifications_sent,
            errors=errors,
        )
        
    except Exception as e:
        logger.exception("Work reminder scheduler failed")
        return EdgeWorkReminderSchedulerResponse(
            success=False,
            message=f"Work reminder scheduler failed: {e}",
            notifications_sent=notifications_sent,
            errors=errors + [str(e)],
        )
