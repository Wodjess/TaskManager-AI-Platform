import uuid
from datetime import datetime, timezone

from sqlalchemy import DateTime, String
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.models.base import Base


class AIModelSetting(Base):
    __tablename__ = "ai_model_settings"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    action_key: Mapped[str] = mapped_column(String)
    action_name: Mapped[str] = mapped_column(String)
    model_name: Mapped[str] = mapped_column(String)
    api_endpoint: Mapped[str] = mapped_column(
        String, default="https://api.openai.com/v1/chat/completions"
    )
    api_provider: Mapped[str] = mapped_column(String, default="openai")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )
    workspace_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
