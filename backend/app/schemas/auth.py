from pydantic import BaseModel, EmailStr, field_validator

from app.db.models.app_role import AppRole


class TokenPair(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"


class LoginRequest(BaseModel):
    email: EmailStr
    password: str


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
    role: AppRole = AppRole.USER

    @field_validator("role", mode="before")
    @classmethod
    def normalize_role(cls, value: str) -> str:
        if isinstance(value, str):
            return value.lower()
        return value


class InvitationCheckRequest(BaseModel):
    email: EmailStr


class InvitationCheckResponse(BaseModel):
    invitation_id: str | None


class InvitationEligibilityResponse(BaseModel):
    can_invite: bool
    reason: str | None = None
    workspace_name: str | None = None
