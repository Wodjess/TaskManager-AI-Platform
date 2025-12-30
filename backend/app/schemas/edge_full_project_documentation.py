from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class EdgeFullProjectDocumentationResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    success: bool
    job_id: str = Field(..., alias="jobId")
    message: str
