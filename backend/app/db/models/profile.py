import uuid
from sqlalchemy import Boolean, Column, DateTime, Numeric, String, Text, func, text
from sqlalchemy.dialects.postgresql import UUID

from app.db.models.base import Base


class Profile(Base):
    __tablename__ = "profiles"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(UUID(as_uuid=True), unique=True, nullable=False, default=uuid.uuid4)
    email = Column(String, unique=True, nullable=False)
    password_hash = Column(String, nullable=False)
    refresh_token_hash = Column(String)
    username = Column(String, unique=True)
    full_name = Column(Text)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)
    salary = Column(Numeric, default=0)
    penalty_percentage = Column(Numeric, default=0)
    bonus_percentage = Column(Numeric, default=0)
    safety_score = Column(Numeric, default=0)
    safety_score_last_updated = Column(DateTime(timezone=True), server_default=func.now())
    auto_time_enabled = Column(Boolean, nullable=False, server_default=text("false"))
    gitlab_username = Column(Text)
    is_active = Column(Boolean, nullable=False, server_default=text("true"))
