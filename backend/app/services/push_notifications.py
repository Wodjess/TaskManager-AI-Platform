"""Push notification service for sending Web Push notifications."""

from __future__ import annotations

import base64
import json
import logging
import os
import time
from pathlib import Path
from urllib.parse import urlparse
from uuid import UUID

from cryptography.hazmat.backends import default_backend
from cryptography.hazmat.primitives import serialization
from pywebpush import webpush, WebPushException
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.push_subscription import PushSubscription

logger = logging.getLogger(__name__)

# Path to VAPID key files
_BASE_PATH = Path(__file__).parent.parent.parent  # backend/
_PRIVATE_KEY_PATH = _BASE_PATH / "private_key.pem"
_PUBLIC_KEY_PATH = _BASE_PATH / "public_key.pem"


def get_vapid_keys() -> tuple[str | None, str | None, str]:
    """Get VAPID keys from PEM files in backend/ directory."""
    public_key = None
    private_key = None
    
    # Read private key path - pywebpush accepts path to PEM file
    if _PRIVATE_KEY_PATH.exists():
        private_key = str(_PRIVATE_KEY_PATH)
        logger.debug(f"Using private key from: {private_key}")
    else:
        logger.warning(f"Private key file not found: {_PRIVATE_KEY_PATH}")
    
    # Read and convert public key to base64 URL-safe format for frontend
    if _PUBLIC_KEY_PATH.exists():
        try:
            with open(_PUBLIC_KEY_PATH, "rb") as f:
                pem_data = f.read()
                key = serialization.load_pem_public_key(pem_data, backend=default_backend())
                # Get raw bytes (65 bytes for P-256 uncompressed point)
                raw_bytes = key.public_bytes(
                    encoding=serialization.Encoding.X962,
                    format=serialization.PublicFormat.UncompressedPoint
                )
                # Convert to base64 URL-safe without padding
                public_key = base64.urlsafe_b64encode(raw_bytes).rstrip(b'=').decode('ascii')
                logger.debug(f"Loaded public key, length: {len(public_key)}")
        except Exception as e:
            logger.error(f"Failed to load public key: {e}")
    else:
        logger.warning(f"Public key file not found: {_PUBLIC_KEY_PATH}")
    
    # Email for VAPID claims
    email = (os.getenv("VAPID_EMAIL") or "").strip()
    if not email:
        email = "mailto:admin@swifttask.ru"
    if not email.startswith("mailto:"):
        email = f"mailto:{email}"
    
    # Diagnostic logging
    if public_key:
        logger.debug(f"VAPID public key loaded, length: {len(public_key)} chars")
    if private_key:
        logger.debug(f"VAPID private key path: {private_key}")
    logger.debug(f"VAPID email: {email}")
    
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
        
        # Build explicit VAPID claims for better Safari/Apple compatibility
        parsed_url = urlparse(subscription.endpoint)
        aud = f"{parsed_url.scheme}://{parsed_url.netloc}"
        exp = int(time.time()) + (12 * 60 * 60)  # 12 hours from now
        
        vapid_claims = {
            "sub": email,
            "aud": aud,
            "exp": exp,
        }

        try:
            webpush(
                subscription_info=subscription_info,
                data=payload,
                vapid_private_key=private_key,
                vapid_claims=vapid_claims,
                timeout=10,  # Prevent hanging on slow endpoints
            )
            sent_count += 1
            logger.debug(f"Push notification sent to subscription {subscription.id}")
        except WebPushException as e:
            status_code = e.response.status_code if e.response else None
            response_text = ""
            if e.response is not None:
                try:
                    response_text = e.response.text[:200]
                except Exception:
                    pass
            
            logger.warning(
                f"Push failed for {subscription.id}: status={status_code}, "
                f"error={str(e)[:100]}, response={response_text}"
            )
            
            # Additional logging for Safari/Apple endpoints
            if "web.push.apple.com" in subscription.endpoint:
                logger.warning(
                    f"Safari push failed. aud={aud}, exp={exp}, "
                    f"email={email}, endpoint={subscription.endpoint[:80]}"
                )
            
            # If subscription is expired or invalid, mark for deletion
            if status_code in (404, 410):
                failed_endpoints.append(subscription.endpoint)
            # Also delete if we can't get a status but error mentions "unsubscribed" or "expired"
            elif status_code is None and ("unsubscribed" in str(e).lower() or "expired" in str(e).lower()):
                failed_endpoints.append(subscription.endpoint)
                
        except Exception as e:
            # Network errors, SSL errors, timeouts, etc.
            logger.warning(
                f"Push failed for {subscription.id}: "
                f"{type(e).__name__}: {str(e)[:150]}"
            )
            # Don't delete subscription on transient errors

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
