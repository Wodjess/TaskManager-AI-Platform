from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class EdgeChangeUserPasswordRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    user_id: str = Field(..., alias="userId")
    new_password: str = Field(..., alias="newPassword")
    workspace_id: str | None = Field(default=None, alias="workspaceId")


class EdgeChangeUserPasswordResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    message: str
    user_id: str = Field(..., alias="userId")
