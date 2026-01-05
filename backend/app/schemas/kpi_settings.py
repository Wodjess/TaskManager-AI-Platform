from pydantic import BaseModel, Field


class KPISettingsResponse(BaseModel):
    workspace_id: str
    hours_multiplier: float = Field(default=1.0)


class KPISettingsUpdateRequest(BaseModel):
    hours_multiplier: float = Field(..., gt=0)
