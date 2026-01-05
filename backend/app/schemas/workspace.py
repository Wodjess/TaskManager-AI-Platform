from datetime import datetime

from pydantic import BaseModel, EmailStr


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
    role: str = "user"
