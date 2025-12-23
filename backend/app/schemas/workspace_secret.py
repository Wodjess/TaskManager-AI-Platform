from pydantic import BaseModel


class WorkspaceSecretItem(BaseModel):
    secret_key: str
    value: str


class WorkspaceSecretUpsertRequest(BaseModel):
    access_token: str
    workspace_id: str
    secrets: list[WorkspaceSecretItem]


class WorkspaceSecretLookupRequest(BaseModel):
    workspace_id: str
    secret_key: str


class WorkspaceSecretLookupResponse(BaseModel):
    secret_key: str
    value: str
