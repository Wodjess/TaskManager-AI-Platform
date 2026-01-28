from __future__ import annotations

from typing import Any

from pydantic import BaseModel


class EdgeStartFileUploadResponse(BaseModel):
    job_id: str
    status: str
    message: str | None = None


class EdgeCheckFileUploadRequest(BaseModel):
    job_id: str


class FileUploadResult(BaseModel):
    passed: bool
    confidence: int = 0
    feedback: str = ""
    commit_sha: str | None = None
    repo: str | None = None


class EdgeCheckFileUploadResponse(BaseModel):
    status: str
    result: FileUploadResult | None = None
    error_message: str | None = None
