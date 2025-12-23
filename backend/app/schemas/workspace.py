from typing import Optional

from pydantic import BaseModel, EmailStr

from app.db.models.enums import AppRole


class WorkspaceCreateRequest(BaseModel):
    name: str
    description: Optional[str] = None


class WorkspaceResponse(BaseModel):
    id: str
    name: str
    description: Optional[str] = None

    class Config:
        from_attributes = True


class InvitationCreateRequest(BaseModel):
    email: EmailStr
    role: AppRole


class InvitationResponse(BaseModel):
    id: str
    email: EmailStr
    workspace_id: str
    role: AppRole

    class Config:
        from_attributes = True
