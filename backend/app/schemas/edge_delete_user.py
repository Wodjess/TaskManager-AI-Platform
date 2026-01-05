from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class EdgeDeleteUserRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    user_id: str = Field(..., alias="userId")
    workspace_id: str | None = Field(default=None, alias="workspaceId")


class EdgeDeleteUserResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    message: str
    deleted_user_id: str = Field(..., alias="deletedUserId")
