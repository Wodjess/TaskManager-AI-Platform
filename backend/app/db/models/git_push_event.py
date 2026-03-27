import uuid
from datetime import datetime

from sqlalchemy import DateTime, String, Index
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.models.base import Base


class GitPushEvent(Base):
    """Stores server-verified push timestamps received via GitLab/GitHub webhooks.

    Each row maps a single commit SHA to the moment our server received the
    push webhook.  These timestamps cannot be faked by the committer.
    """

    __tablename__ = "git_push_events"
    __table_args__ = (
        Index("ix_git_push_events_commit_sha", "commit_sha"),
        Index("ix_git_push_events_workspace_pushed", "workspace_id", "pushed_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    workspace_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True))
    provider: Mapped[str] = mapped_column(String)  # "gitlab" | "github"
    repo_name: Mapped[str] = mapped_column(String)
    branch: Mapped[str] = mapped_column(String)
    commit_sha: Mapped[str] = mapped_column(String)
    author_name: Mapped[str | None] = mapped_column(String, nullable=True)
    author_email: Mapped[str | None] = mapped_column(String, nullable=True)
    pushed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), doc="Server timestamp when webhook was received"
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=datetime.utcnow
    )
