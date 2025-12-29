from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class EdgeDailySummarySchedulerResult(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    workspace_id: str = Field(..., alias="workspaceId")
    workspace_name: str = Field(..., alias="workspaceName")
    status: str
    error: str | None = None


class EdgeDailySummarySchedulerResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    success: bool
    date: str
    total_workspaces: int = Field(..., alias="totalWorkspaces")
    success_count: int = Field(..., alias="successCount")
    error_count: int = Field(..., alias="errorCount")
    skipped_count: int = Field(..., alias="skippedCount")
    results: list[EdgeDailySummarySchedulerResult]
