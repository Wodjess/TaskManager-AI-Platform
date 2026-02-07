import uuid
from datetime import datetime, timezone
from decimal import Decimal

from sqlalchemy import Boolean, CheckConstraint, DateTime, Integer, Numeric, String, text
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.models.base import Base


class Task(Base):
    __tablename__ = "tasks"
    __table_args__ = (
        CheckConstraint(
            "status IN ('pending', 'in_progress', 'completed')",
            name="tasks_status_check",
        ),
        CheckConstraint("priority >= 0 AND priority <= 10", name="tasks_priority_check"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    title: Mapped[str] = mapped_column(String, nullable=False)
    description: Mapped[str | None] = mapped_column(String)
    assigned_to: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    assigned_by: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    status: Mapped[str] = mapped_column(String, default="pending", nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    priority: Mapped[int] = mapped_column(Integer, default=5, nullable=False)
    deadline: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    canvas_nodes: Mapped[dict | None] = mapped_column(JSONB)
    canvas_edges: Mapped[dict | None] = mapped_column(JSONB)
    estimated_hours: Mapped[Decimal | None] = mapped_column(Numeric)
    github_repo: Mapped[str | None] = mapped_column(String)
    commit_sha: Mapped[str | None] = mapped_column(String)
    code_review_passed: Mapped[bool | None] = mapped_column(Boolean, default=False)
    last_ai_verification_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_ai_verification_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    ai_reasoning_summary: Mapped[dict | None] = mapped_column(JSONB)
    ai_verification_context: Mapped[str | None] = mapped_column(String)
    ai_full_response: Mapped[dict | None] = mapped_column(JSONB)
    verification_history: Mapped[list | None] = mapped_column(
        JSONB, server_default=text("'[]'::jsonb")
    )
    file_finder_criteria: Mapped[list | None] = mapped_column(
        JSONB, server_default=text("'[]'::jsonb")
    )
    branch: Mapped[str | None] = mapped_column(String)
    workspace_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    estimate_on_completion: Mapped[bool] = mapped_column(Boolean, default=False)
    attachments: Mapped[list | None] = mapped_column(
        JSONB, server_default=text("'[]'::jsonb")
    )
