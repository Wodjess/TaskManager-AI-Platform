import uuid
from datetime import datetime

from sqlalchemy import DateTime, Enum, String
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.app_role import AppRole
from app.db.models.base import Base


class WorkspaceMember(Base):
    __tablename__ = "workspace_members"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    workspace_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True))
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

    @staticmethod
    async def fetch_member(
        db: AsyncSession, user_id: uuid.UUID, workspace_id: str
    ) -> "WorkspaceMember | None":
        result = await db.execute(
            select(WorkspaceMember).where(
                WorkspaceMember.user_id == user_id,
                WorkspaceMember.workspace_id == workspace_id,
            )
        )
        return result.scalars().first()

    @staticmethod
    async def fetch_primary_workspace(
        db: AsyncSession, user_id: uuid.UUID
    ) -> str | None:
        """Return the single workspace_id for a user (1 user → 1 workspace).

        We keep it as a string because we store workspace_id inside JWT payload.
        """
        result = await db.execute(
            select(WorkspaceMember.workspace_id)
            .where(WorkspaceMember.user_id == user_id)
            .order_by(WorkspaceMember.created_at.asc())
            .limit(1)
        )
        row = result.first()
        if not row:
            return None
        return str(row[0])
