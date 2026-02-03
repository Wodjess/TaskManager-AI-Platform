import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, Numeric, String
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.models.base import Base


class Profile(Base):
    __tablename__ = "profiles"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), unique=True)
    username: Mapped[str | None] = mapped_column(String, unique=True)
    full_name: Mapped[str | None] = mapped_column(String)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=datetime.utcnow)
    salary: Mapped[float] = mapped_column(Numeric, default=0)
    penalty_percentage: Mapped[float] = mapped_column(Numeric, default=0)
    bonus_percentage: Mapped[float] = mapped_column(Numeric, default=0)
    safety_score: Mapped[float] = mapped_column(Numeric, default=0)
    safety_score_last_updated: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=datetime.utcnow)
    auto_time_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    gitlab_username: Mapped[str | None] = mapped_column(String)
    git_email: Mapped[str | None] = mapped_column(String)
    timezone: Mapped[str] = mapped_column(String, default="Europe/Moscow")
    job_title: Mapped[str | None] = mapped_column(String)
