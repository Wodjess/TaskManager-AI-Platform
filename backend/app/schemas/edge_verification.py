from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.ai import ChatMessage


class EdgeStartVerificationRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    repo: str
    commit_sha: str = Field(..., alias="commitSha")
    task_description: str = Field(..., alias="taskDescription")
    task_id: str | None = Field(default=None, alias="taskId")
    workspace_id: str | None = Field(default=None, alias="workspaceId")


class EdgeStartVerificationResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    job_id: str = Field(..., alias="jobId")
    status: str
    message: str


class EdgeCheckVerificationRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    job_id: str = Field(..., alias="jobId")


class EdgeCheckVerificationResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    job_id: str = Field(..., alias="jobId")
    status: str
    result: dict | None = None
    error_message: str | None = Field(default=None, alias="errorMessage")
    created_at: datetime | None = Field(default=None, alias="createdAt")
    updated_at: datetime | None = Field(default=None, alias="updatedAt")
    completed_at: datetime | None = Field(default=None, alias="completedAt")


class EdgeContinueVerificationChatRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    messages: list[ChatMessage]
    original_context: str = Field(..., alias="originalContext")
    workspace_id: str | None = Field(default=None, alias="workspaceId")


class EdgeContinueVerificationChatResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    response: str
