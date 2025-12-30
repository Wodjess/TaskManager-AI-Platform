from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class EdgeVerifyCodeWithAIRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    repo: str | None = None
    commit_sha: str = Field(..., alias="commitSha")
    task_description: str | None = Field(default=None, alias="taskDescription")
    task_id: str | None = Field(default=None, alias="taskId")
    workspace_id: str | None = Field(default=None, alias="workspaceId")
    user_access_token: str | None = None
