import uuid
from sqlalchemy import Column, DateTime, Text, func, text
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.types import Enum as SqlEnum

from app.db.models.base import Base
from app.db.models.enums import AppRole


class Invitation(Base):
    __tablename__ = "invitations"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    email = Column(Text, nullable=False)
    workspace_id = Column(UUID(as_uuid=True), nullable=False)
    role = Column(SqlEnum(AppRole, name="app_role", create_constraint=False), nullable=False)
    invited_by = Column(UUID(as_uuid=True), nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    expires_at = Column(DateTime(timezone=True), server_default=text("now() + interval '30 days'"))
    used_at = Column(DateTime(timezone=True))
