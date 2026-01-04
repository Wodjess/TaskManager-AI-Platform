import uuid
from datetime import datetime

from sqlalchemy import DateTime, Enum, String, select
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from app.db.models.app_role import AppRole
from app.db.models.base import Base


class UserRole(Base):
    __tablename__ = "user_roles"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True))
    role: Mapped[AppRole] = mapped_column(
        Enum(
            AppRole,
            name="app_role",
            native_enum=True,
            values_callable=lambda enum: [entry.value for entry in enum],
        ),
        default=AppRole.USER,
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=datetime.utcnow)
    workspace_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)

    @staticmethod
    async def fetch_primary_role(
        db: AsyncSession, user_id: uuid.UUID
    ) -> AppRole | None:
        result = await db.execute(select(UserRole).where(UserRole.user_id == user_id))
        role = result.scalars().first()
        return role.role if role else None
