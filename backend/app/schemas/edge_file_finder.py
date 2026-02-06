from __future__ import annotations

from pydantic import BaseModel, Field


class EdgeStartFileFinderRequest(BaseModel):
    task_id: str = Field(..., alias="taskId")
    task_description: str = Field(..., alias="taskDescription")
    workspace_id: str | None = Field(None, alias="workspaceId")

    class Config:
        populate_by_name = True


class EdgeStartFileFinderResponse(BaseModel):
    job_id: str = Field(..., alias="jobId")
    status: str
    message: str
    resumed: bool = False

    class Config:
        populate_by_name = True


class EdgeCheckFileFinderRequest(BaseModel):
    job_id: str = Field(..., alias="jobId")

    class Config:
        populate_by_name = True


class FileFinderResult(BaseModel):
    files_found: list[str] = Field(default_factory=list, alias="filesFound")
    commits_checked: list[dict] = Field(default_factory=list, alias="commitsChecked")
    criteria_results: list[dict] = Field(default_factory=list, alias="criteriaResults")
    evidence: list[dict] = Field(default_factory=list, alias="evidence")
    passed: bool = False
    reasoning: str
    confidence: int

    class Config:
        populate_by_name = True


class ToolLogEntry(BaseModel):
    tool: str
    args: dict | None = None
    status: str
    timestamp: str

    class Config:
        populate_by_name = True


class EdgeCheckFileFinderResponse(BaseModel):
    status: str
    result: FileFinderResult | None = None
    error_message: str | None = Field(None, alias="errorMessage")
    tool_log: list[ToolLogEntry] | None = Field(None, alias="toolLog")

    class Config:
        populate_by_name = True


class EdgeCheckActiveFileFinderRequest(BaseModel):
    task_id: str = Field(..., alias="taskId")

    class Config:
        populate_by_name = True


class EdgeCheckActiveFileFinderResponse(BaseModel):
    has_active_job: bool = Field(..., alias="hasActiveJob")
    job_id: str | None = Field(None, alias="jobId")
    status: str | None = None
    tool_log: list[ToolLogEntry] | None = Field(None, alias="toolLog")

    class Config:
        populate_by_name = True
