"""Push notification service for sending Web Push notifications."""

from __future__ import annotations

import json
import logging
import os
from uuid import UUID

from pywebpush import webpush, WebPushException
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.push_subscription import PushSubscription

logger = logging.getLogger(__name__)


def get_vapid_keys() -> tuple[str | None, str | None, str]:
    """Get VAPID keys from environment."""
    public_key = os.getenv("VAPID_PUBLIC_KEY")
    private_key = os.getenv("VAPID_PRIVATE_KEY")
    
    # Handle empty or missing VAPID_EMAIL properly
    email = (os.getenv("VAPID_EMAIL") or "").strip()
    
    # Use default if empty
    if not email:
        email = "mailto:admin@swifttask.ru"
    
    # Ensure mailto: prefix
    if not email.startswith("mailto:"):
        email = f"mailto:{email}"
    
    return public_key, private_key, email


async def send_push_notification(
    db: AsyncSession,
    user_id: UUID,
    title: str,
    body: str,
    url: str | None = None,
    tag: str | None = None,
) -> int:
    """
    Send a push notification to all subscriptions for a user.
    
    Returns the number of successfully sent notifications.
    """
    public_key, private_key, email = get_vapid_keys()
    
    if not public_key or not private_key:
        logger.warning("VAPID keys not configured, skipping push notification")
        return 0

    subscriptions = await PushSubscription.get_subscriptions_for_user(db, user_id)
    
    if not subscriptions:
        logger.debug(f"No push subscriptions found for user {user_id}")
        return 0

    payload = json.dumps({
        "title": title,
        "body": body,
        "url": url or "/",
        "tag": tag,
    })

    sent_count = 0
    failed_endpoints = []

    for subscription in subscriptions:
        subscription_info = {
            "endpoint": subscription.endpoint,
            "keys": {
                "p256dh": subscription.p256dh,
                "auth": subscription.auth,
            }
        }

        try:
            webpush(
                subscription_info=subscription_info,
                data=payload,
                vapid_private_key=private_key,
                vapid_claims={"sub": email},
            )
            sent_count += 1
            logger.debug(f"Push notification sent to subscription {subscription.id}")
        except WebPushException as e:
            logger.error(f"Failed to send push notification: {e}")
            # If subscription is expired or invalid, mark for deletion
            if e.response and e.response.status_code in (404, 410):
                failed_endpoints.append(subscription.endpoint)

    # Clean up expired subscriptions
    for endpoint in failed_endpoints:
        await PushSubscription.delete_subscription(db, user_id, endpoint)
        logger.info(f"Removed expired subscription for user {user_id}")

    return sent_count


async def send_new_task_notification(
    db: AsyncSession,
    user_id: UUID,
    task_title: str,
    task_id: str,
) -> int:
    """Send a notification about a new task assignment."""
    return await send_push_notification(
        db=db,
        user_id=user_id,
        title="📋 Новая задача",
        body=task_title[:100] + ("..." if len(task_title) > 100 else ""),
        url=f"/tasks?task={task_id}",
        tag=f"new-task-{task_id}",
    )
