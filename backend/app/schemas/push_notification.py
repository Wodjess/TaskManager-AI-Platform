"""Schemas for push notifications."""

from pydantic import BaseModel


class PushSubscriptionCreate(BaseModel):
    """Request schema for creating a push subscription."""
    endpoint: str
    p256dh: str
    auth: str


class PushSubscriptionResponse(BaseModel):
    """Response schema for push subscription operations."""
    success: bool
    message: str


class VapidPublicKeyResponse(BaseModel):
    """Response schema for VAPID public key."""
    public_key: str | None
