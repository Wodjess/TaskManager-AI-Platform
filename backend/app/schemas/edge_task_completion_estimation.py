from __future__ import annotations

from pydantic import BaseModel, Field


class EdgeStartTaskCompletionEstimationRequest(BaseModel):
    task_id: str = Field(..., alias="taskId")
    workspace_id: str | None = Field(default=None, alias="workspaceId")
    force: bool = False

    class Config:
        populate_by_name = True


class EdgeStartTaskCompletionEstimationResponse(BaseModel):
    job_id: str = Field(..., alias="jobId")
    status: str
    stage: str
    message: str
    resumed: bool = False

    class Config:
        populate_by_name = True


class EdgeCheckTaskCompletionEstimationRequest(BaseModel):
    job_id: str = Field(..., alias="jobId")

    class Config:
        populate_by_name = True


class EdgeTaskCompletionEstimationResult(BaseModel):
    estimated_hours: float | None = Field(default=None, alias="estimatedHours")
    confidence: int | None = None
    reasoning: str | None = None
    deterministic_hours: float | None = Field(default=None, alias="deterministicHours")
    wall_clock_hours: float | None = Field(default=None, alias="wallClockHours")
    total_commits: int | None = Field(default=None, alias="totalCommits")
    relevant_commits: int | None = Field(default=None, alias="relevantCommits")
    relevant_breakdown: list[dict] | None = Field(default=None, alias="relevantBreakdown")

    class Config:
        populate_by_name = True


class EdgeCheckTaskCompletionEstimationResponse(BaseModel):
    status: str
    stage: str
    progress: int
    total_commits: int = Field(alias="totalCommits")
    processed_commits: int = Field(alias="processedCommits")
    relevant_commits: int = Field(alias="relevantCommits")
    result: EdgeTaskCompletionEstimationResult | None = None
    error_message: str | None = Field(default=None, alias="errorMessage")

    class Config:
        populate_by_name = True


class EdgeCheckActiveTaskCompletionEstimationRequest(BaseModel):
    task_id: str = Field(..., alias="taskId")

    class Config:
        populate_by_name = True


class EdgeCheckActiveTaskCompletionEstimationResponse(BaseModel):
    has_active_job: bool = Field(..., alias="hasActiveJob")
    job_id: str | None = Field(default=None, alias="jobId")
    status: str | None = None
    stage: str | None = None
    progress: int | None = None

    class Config:
        populate_by_name = True
