from pydantic import BaseModel


class AIWriterSettingResponse(BaseModel):
    id: str
    workspace_id: str | None
    days_period: int
    enabled: bool
    updated_at: str | None = None
    last_run_at: str | None = None


class AIWriterSettingUpdateRequest(BaseModel):
    days_period: int | None = None
    enabled: bool | None = None
