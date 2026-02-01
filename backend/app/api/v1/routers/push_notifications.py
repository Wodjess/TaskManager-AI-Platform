"""Push notifications API endpoints."""

from __future__ import annotations

import logging

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_current_user, get_db
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.push_subscription import PushSubscription
from app.schemas.push_notification import (
    PushSubscriptionCreate,
    PushSubscriptionResponse,
    VapidPublicKeyResponse,
)
from app.services.push_notifications import get_vapid_keys

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/push", tags=["push-notifications"])


@router.get("/vapid-public-key", response_model=VapidPublicKeyResponse)
async def get_vapid_public_key() -> VapidPublicKeyResponse:
    """Get the VAPID public key for push subscription."""
    public_key, _, _ = get_vapid_keys()
    return VapidPublicKeyResponse(public_key=public_key)


@router.post("/subscribe", response_model=PushSubscriptionResponse)
async def subscribe(
    payload: PushSubscriptionCreate,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> PushSubscriptionResponse:
    """Subscribe to push notifications."""
    # Create or update subscription
    await PushSubscription.create_subscription(
        db=db,
        user_id=current_user.id,
        endpoint=payload.endpoint,
        p256dh=payload.p256dh,
        auth=payload.auth,
    )

    # Clean up old subscriptions for this user (different endpoints)
    deleted_count = await PushSubscription.delete_other_subscriptions(
        db=db,
        user_id=current_user.id,
        keep_endpoint=payload.endpoint,
    )
    if deleted_count > 0:
        logger.info(f"Cleaned up {deleted_count} old subscriptions for user {current_user.id}")

    return PushSubscriptionResponse(
        success=True,
        message="Подписка на уведомления активирована",
    )


@router.post("/unsubscribe", response_model=PushSubscriptionResponse)
async def unsubscribe(
    payload: PushSubscriptionCreate,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> PushSubscriptionResponse:
    """Unsubscribe from push notifications."""
    deleted = await PushSubscription.delete_subscription(
        db=db,
        user_id=current_user.id,
        endpoint=payload.endpoint,
    )
    if deleted:
        return PushSubscriptionResponse(
            success=True,
            message="Подписка на уведомления отключена",
        )
    return PushSubscriptionResponse(
        success=False,
        message="Подписка не найдена",
    )
