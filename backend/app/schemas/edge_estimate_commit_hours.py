from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class EdgeEstimateCommitHoursRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    workspace_id: str | None = Field(default=None, alias="workspaceId")
    date: str | None = None
    user_id: str | None = Field(default=None, alias="userId")
    force: bool = False


class EdgeEstimateCommitHoursResult(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    user_id: str = Field(..., alias="userId")
    username: str
    status: str
    reason: str | None = None
    hours: float | None = None
    reasoning: str | None = None
    commits_count: int | None = Field(default=None, alias="commitsCount")
    error: str | None = None


class EdgeEstimateCommitHoursResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    success: bool
    date: str | None = None
    results: list[EdgeEstimateCommitHoursResult] | None = None
    message: str | None = None
