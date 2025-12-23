from pydantic import BaseModel, EmailStr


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
    role: str = "user"
