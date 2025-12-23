from typing import Optional

from pydantic import BaseModel, EmailStr, Field


class LoginRequest(BaseModel):
    email: EmailStr
    password: str


class RegisterRequest(BaseModel):
    invitation_id: str
    email: EmailStr
    password: str
    full_name: Optional[str] = None
    username: Optional[str] = None


class RefreshRequest(BaseModel):
    refresh_token: str


class BootstrapSuperAdminRequest(BaseModel):
    email: EmailStr
    password: str
    full_name: Optional[str] = None
    username: Optional[str] = None
    bootstrap_key: Optional[str] = Field(default=None, description="Required when SUPERADMIN_BOOTSTRAP_KEY is set")


class TokenResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"


class ProfileResponse(BaseModel):
    user_id: str
    email: EmailStr
    full_name: Optional[str] = None
    username: Optional[str] = None

    class Config:
        from_attributes = True
