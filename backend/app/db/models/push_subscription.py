"""Push subscription model for Web Push notifications."""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import Column, DateTime, ForeignKey, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.future import select
from sqlalchemy.orm import relationship

from app.db.models.base import Base


class PushSubscription(Base):
    """Stores Web Push subscriptions for users."""

    __tablename__ = "push_subscriptions"
    __table_args__ = (
        UniqueConstraint("user_id", "endpoint", name="uq_push_subscriptions_user_endpoint"),
    )

    id = Column(PGUUID(as_uuid=True), primary_key=True, server_default="gen_random_uuid()")
    user_id = Column(
        PGUUID(as_uuid=True),
        ForeignKey("auth_credentials.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    endpoint = Column(Text, nullable=False)
    p256dh = Column(Text, nullable=False)
    auth = Column(Text, nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default="now()")

    # Relationships
    user = relationship("AuthCredentials", back_populates="push_subscriptions")

    @classmethod
    async def get_subscriptions_for_user(
        cls, db: AsyncSession, user_id: UUID
    ) -> list["PushSubscription"]:
        """Get all push subscriptions for a user."""
        result = await db.execute(
            select(cls).where(cls.user_id == user_id)
        )
        return list(result.scalars().all())

    @classmethod
    async def create_subscription(
        cls,
        db: AsyncSession,
        user_id: UUID,
        endpoint: str,
        p256dh: str,
        auth: str,
    ) -> "PushSubscription":
        """Create or update a push subscription."""
        # Check if subscription already exists
        result = await db.execute(
            select(cls).where(cls.user_id == user_id, cls.endpoint == endpoint)
        )
        existing = result.scalars().first()

        if existing:
            existing.p256dh = p256dh
            existing.auth = auth
            await db.commit()
            await db.refresh(existing)
            return existing

        subscription = cls(
            user_id=user_id,
            endpoint=endpoint,
            p256dh=p256dh,
            auth=auth,
        )
        db.add(subscription)
        await db.commit()
        await db.refresh(subscription)
        return subscription

    @classmethod
    async def delete_subscription(
        cls, db: AsyncSession, user_id: UUID, endpoint: str
    ) -> bool:
        """Delete a push subscription."""
        result = await db.execute(
            select(cls).where(cls.user_id == user_id, cls.endpoint == endpoint)
        )
        subscription = result.scalars().first()
        if subscription:
            await db.delete(subscription)
            await db.commit()
            return True
        return False

    @classmethod
    async def delete_other_subscriptions(
        cls, db: AsyncSession, user_id: UUID, keep_endpoint: str
    ) -> int:
        """Delete all subscriptions for user except the specified endpoint."""
        from sqlalchemy import delete

        result = await db.execute(
            delete(cls).where(
                cls.user_id == user_id,
                cls.endpoint != keep_endpoint
            )
        )
        await db.commit()
        return result.rowcount
