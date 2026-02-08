from datetime import datetime

from pydantic import BaseModel, EmailStr


class TokenPair(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"


class LoginRequest(BaseModel):
    email: EmailStr
    password: str


class TelegramWebAppLoginRequest(BaseModel):
    init_data: str


class RefreshRequest(BaseModel):
    refresh_token: str


class RegisterRequest(BaseModel):
    invitation_id: str
    password: str
    full_name: str | None = None
    username: str | None = None


class WorkspaceCreateRequest(BaseModel):
    name: str
    description: str | None = None


class InvitationCreateRequest(BaseModel):
    email: EmailStr
    workspace_id: str
    role: str = "user"


class InvitationCheckRequest(BaseModel):
    email: EmailStr
    workspace_id: str | None = None


class InvitationCheckResponse(BaseModel):
    invitation_id: str | None


class InvitationConfirmRequest(BaseModel):
    token: str


class InvitationConfirmResponse(BaseModel):
    invitation_id: str
    email: EmailStr
    workspace_name: str | None = None
    expires_at: datetime | None = None


class InvitationEligibilityResponse(BaseModel):
    can_invite: bool
    reason: str | None = None
    workspace_name: str | None = None
