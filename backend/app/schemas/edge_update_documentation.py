from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class EdgeUpdateDocumentationRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    days: int | None = Field(default=1)
    date: str | None = None


class EdgeUpdateDocumentationResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    job_id: str = Field(..., alias="jobId")
    files_found: int = Field(..., alias="filesFound")
    message: str | None = None
