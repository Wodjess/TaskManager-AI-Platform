from datetime import datetime

from pydantic import BaseModel, EmailStr, field_validator

from app.db.models.app_role import AppRole


class WorkspaceResponse(BaseModel):
    id: str
    name: str
    description: str | None
    created_by: str
    created_at: datetime
    updated_at: datetime
    is_active: bool


class WorkspaceMemberResponse(BaseModel):
    id: str
    user_id: str
    role: str
    created_at: datetime


class WorkspaceInviteRequest(BaseModel):
    email: EmailStr
    role: AppRole = AppRole.USER

    @field_validator("role", mode="before")
    @classmethod
    def normalize_role(cls, value: str) -> str:
        if isinstance(value, str):
            return value.lower()
        return value
