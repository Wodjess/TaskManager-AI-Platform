from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class EdgeStartFileUploadResponse(BaseModel):
    job_id: str = Field(..., alias="jobId")
    status: str
    message: str | None = None

    class Config:
        populate_by_name = True


class EdgeCheckFileUploadRequest(BaseModel):
    job_id: str = Field(..., alias="jobId")

    class Config:
        populate_by_name = True


class FileUploadResult(BaseModel):
    passed: bool
    confidence: int = 0
    feedback: str = ""
    commit_sha: str | None = Field(None, alias="commitSha")
    repo: str | None = None

    class Config:
        populate_by_name = True


class EdgeCheckFileUploadResponse(BaseModel):
    status: str
    result: FileUploadResult | None = None
    error_message: str | None = Field(None, alias="errorMessage")

    class Config:
        populate_by_name = True
