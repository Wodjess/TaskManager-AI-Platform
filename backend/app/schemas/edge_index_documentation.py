from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class EdgeIndexDocumentationResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    success: bool
    summary: dict = Field(default_factory=dict)
