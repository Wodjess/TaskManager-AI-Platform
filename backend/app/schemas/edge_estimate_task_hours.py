from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class EdgeEstimateTaskHoursRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    task_description: str | None = Field(default=None, alias="taskDescription")
    task_id: str | None = Field(default=None, alias="taskId")
    workspace_id: str | None = Field(default=None, alias="workspaceId")


class EdgeEstimateTaskHoursResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    hours: float
    task_id: str | None = Field(default=None, alias="taskId")
