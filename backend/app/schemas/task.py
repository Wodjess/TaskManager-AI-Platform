from datetime import datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field


class TaskResponse(BaseModel):
    id: str
    title: str
    description: str | None
    assigned_to: str | None
    assigned_by: str
    status: str
    priority: int
    deadline: datetime | None
    created_at: datetime
    updated_at: datetime
    completed_at: datetime | None
    workspace_id: str | None
    estimated_hours: Decimal | None = None
    canvas_nodes: list | None = None
    canvas_edges: list | None = None
    github_repo: str | None = None
    branch: str | None = None
    commit_sha: str | None = None
    code_review_passed: bool | None = None
    last_ai_verification_at: datetime | None = None
    last_ai_verification_by: str | None = None
    ai_reasoning_summary: dict | None = None
    ai_verification_context: str | None = None
    ai_full_response: dict | None = None
    verification_history: list | None = None
    file_finder_criteria: list | None = None
    started_at: datetime | None = None
    estimate_on_completion: bool | None = None
    attachments: list | None = None



class TaskCreateRequest(BaseModel):
    workspace_uuid: str
    title: str
    description: str | None = None
    assigned_to: str | None = None
    priority: int | None = Field(default=None, ge=0, le=10)
    deadline: datetime | None = None
    estimate_on_completion: bool | None = None


class TaskUpdatePatch(BaseModel):
    title: str | None = None
    description: str | None = None
    assigned_to: str | None = None
    status: Literal["pending", "in_progress", "completed"] | None = None
    priority: int | None = Field(default=None, ge=0, le=10)
    deadline: datetime | None = None
    completed_at: datetime | None = None
    canvas_nodes: list | None = None
    canvas_edges: list | None = None
    estimated_hours: Decimal | None = None
    github_repo: str | None = None
    branch: str | None = None
    commit_sha: str | None = None
    code_review_passed: bool | None = None
    ai_verification_context: str | None = None
    last_ai_verification_at: datetime | None = None
    last_ai_verification_by: str | None = None
    ai_reasoning_summary: dict | None = None
    ai_full_response: dict | None = None
    verification_history: list | None = None
    file_finder_criteria: list | None = None
    started_at: datetime | None = None
    estimate_on_completion: bool | None = None
    attachments: list | None = None



class TaskUpdateRequest(BaseModel):
    workspace_uuid: str
    task_id: str
    patch: TaskUpdatePatch


class TaskListFilters(BaseModel):
    status: list[Literal["pending", "in_progress", "completed"]] | None = None
    assigned_to: str | None = None
    assigned_by: str | None = None
    search: str | None = None
    deadline_before: datetime | None = None
    deadline_after: datetime | None = None
    priority_min: int | None = Field(default=None, ge=0, le=10)
    priority_max: int | None = Field(default=None, ge=0, le=10)
    github_repo: str | None = None
    branch: str | None = None
    code_review_passed: bool | None = None


class TaskListPagination(BaseModel):
    limit: int = Field(default=50, ge=1, le=200)
    offset: int = Field(default=0, ge=0)


class TaskListSort(BaseModel):
    field: Literal["created_at", "updated_at", "deadline", "priority"] = "created_at"
    direction: Literal["asc", "desc"] = "desc"


class TaskListRequest(BaseModel):
    workspace_uuid: str
    filters: TaskListFilters | None = None
    pagination: TaskListPagination | None = None
    sort: TaskListSort | None = None


class TaskGetRequest(BaseModel):
    workspace_uuid: str
    task_id: str


class TaskDeleteRequest(BaseModel):
    workspace_uuid: str
    task_id: str


class TaskToggleCheckboxRequest(BaseModel):
    workspace_uuid: str
    task_id: str
    checkbox_index: int
    checked: bool


class TaskVerifyCodeRequest(BaseModel):
    task_id: str | None = None
    workspace_uuid: str | None = None
    commit_sha: str
    repo: str | None = None
    task_description: str | None = None


class TaskVerifyCommitInfo(BaseModel):
    message: str
    author: str
    date: str
    filesChanged: int


class TaskVerifyResponse(BaseModel):
    passed: bool
    confidence: float
    feedback: str
    issues: list[str]
    commitInfo: TaskVerifyCommitInfo


class TaskDownloadAttachmentRequest(BaseModel):
    workspace_uuid: str
    task_id: str
    filename: str


class TaskAttachment(BaseModel):
    filename: str
    path: str
    size: int
    uploaded_at: str
    commit_sha: str
    repo: str
    commitInfo: TaskVerifyCommitInfo


class StartAttachmentUploadResponse(BaseModel):
    job_id: str = Field(..., alias="jobId")
    task_id: str = Field(..., alias="taskId")
    status: str
    message: str | None = None

    class Config:
        populate_by_name = True


class CheckAttachmentUploadRequest(BaseModel):
    job_id: str = Field(..., alias="jobId")

    class Config:
        populate_by_name = True


class AttachmentUploadResult(BaseModel):
    success: bool
    commit_sha: str | None = Field(None, alias="commitSha")
    repo: str | None = None
    files_uploaded: int = Field(0, alias="filesUploaded")

    class Config:
        populate_by_name = True


class CheckAttachmentUploadResponse(BaseModel):
    status: str
    result: AttachmentUploadResult | None = None
    error_message: str | None = Field(None, alias="errorMessage")

    class Config:
        populate_by_name = True
