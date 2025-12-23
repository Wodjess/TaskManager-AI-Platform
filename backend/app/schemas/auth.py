import uuid
from datetime import datetime
from pydantic import BaseModel, EmailStr, Field

from app.db.models.models import AppRole


class TokenPair(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"


class LoginRequest(BaseModel):
    email: EmailStr
    password: str


class RegisterRequest(BaseModel):
    invitation_id: uuid.UUID
    email: EmailStr
    password: str = Field(min_length=8)
    full_name: str | None = None
    username: str | None = None


class InvitationCreateRequest(BaseModel):
    email: EmailStr
    workspace_id: uuid.UUID
    role: AppRole = AppRole.user


class InvitationResponse(BaseModel):
    id: uuid.UUID
    email: EmailStr
    workspace_id: uuid.UUID
    role: AppRole
    invited_by: uuid.UUID
    created_at: datetime
    expires_at: datetime


class WorkspaceCreateRequest(BaseModel):
    name: str
    description: str | None = None


class WorkspaceResponse(BaseModel):
    id: uuid.UUID
    name: str
    description: str | None
    created_by: uuid.UUID
    created_at: datetime
