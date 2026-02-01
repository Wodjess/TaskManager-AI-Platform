from pydantic import BaseModel, Field


class KPISettingsResponse(BaseModel):
    workspace_id: str
    hours_multiplier: float = Field(default=1.0)
    work_start_hour: int = Field(default=12)
    work_end_hour: int = Field(default=20)
    show_salary: bool = Field(default=True)


class KPISettingsUpdateRequest(BaseModel):
    hours_multiplier: float = Field(..., gt=0)
    work_start_hour: int = Field(default=12, ge=0, le=23)
    work_end_hour: int = Field(default=20, ge=1, le=24)
    show_salary: bool = Field(default=True)
