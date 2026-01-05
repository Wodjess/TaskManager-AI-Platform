from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class EdgeProcessDocumentationQueueResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    success: bool
    message: str
    file: str | None = None
    job_id: str | None = Field(default=None, alias="jobId")
