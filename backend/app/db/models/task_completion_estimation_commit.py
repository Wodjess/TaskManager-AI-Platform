from __future__ import annotations

import uuid
from datetime import datetime, timezone

from sqlalchemy import DateTime, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.models.base import Base


class TaskCompletionEstimationCommit(Base):
    __tablename__ = "task_completion_estimation_commits"
    __table_args__ = (
        UniqueConstraint(
            "job_id",
            "repo",
            "commit_sha",
            name="uq_task_completion_commit_job_repo_sha",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    job_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("task_completion_estimation_jobs.id", ondelete="CASCADE"),
        nullable=False,
    )
    workspace_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    repo: Mapped[str] = mapped_column(String(512), nullable=False)
    branch: Mapped[str] = mapped_column(String(255), nullable=False)
    commit_sha: Mapped[str] = mapped_column(String(128), nullable=False)
    commit_message: Mapped[str] = mapped_column(Text, nullable=False, default="")
    commit_timestamp: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    meta: Mapped[dict | None] = mapped_column(JSONB)
    files_preview: Mapped[list | None] = mapped_column(JSONB)
    details: Mapped[dict | None] = mapped_column(JSONB)

    relevance: Mapped[str | None] = mapped_column(String(20))
    relevance_percent: Mapped[int | None] = mapped_column(Integer)
    relevance_reasoning: Mapped[str | None] = mapped_column(Text)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=lambda: datetime.now(timezone.utc)
    )
