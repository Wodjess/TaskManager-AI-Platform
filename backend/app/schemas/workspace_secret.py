from datetime import datetime
from pydantic import BaseModel


class WorkspaceSecretItem(BaseModel):
    secret_key: str
    value: str


class WorkspaceSecretUpsertRequest(BaseModel):
    workspace_id: str
    secrets: list[WorkspaceSecretItem]


class WorkspaceSecretLookupRequest(BaseModel):
    workspace_id: str
    secret_key: str


class WorkspaceSecretLookupResponse(BaseModel):
    secret_key: str
    value: str


class WorkspaceSecretDiagnoseRequest(BaseModel):
    workspace_id: str
    secret_key: str
    probe: bool = False


class WorkspaceSecretDiagnoseResponse(BaseModel):
    secret_key: str
    source: str
    fingerprint: str | None
    last4: str | None
    updated_at: datetime | None
    probe_status: int | None = None
    probe_error: str | None = None
