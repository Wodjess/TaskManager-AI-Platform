from pydantic import BaseModel


class AIModelSettingResponse(BaseModel):
    id: str
    workspace_id: str | None
    action_key: str
    action_name: str
    model_name: str
    api_endpoint: str
    api_provider: str
    updated_at: str | None = None


class AIModelSettingCreateRequest(BaseModel):
    workspace_id: str
    action_key: str
    action_name: str
    model_name: str
    api_endpoint: str
    api_provider: str


class AIModelSettingBulkCreateRequest(BaseModel):
    items: list[AIModelSettingCreateRequest]


class AIModelSettingUpdateRequest(BaseModel):
    model_name: str | None = None
    api_endpoint: str | None = None
    api_provider: str | None = None
    updated_at: str | None = None
