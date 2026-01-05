from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class EdgeIncrementSafetyScoresResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    success: bool
    data: dict = Field(default_factory=dict)
