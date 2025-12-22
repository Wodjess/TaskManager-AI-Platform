from __future__ import annotations

from typing import List, Optional

from pydantic import BaseModel


class AiWriterSchedulerResult(BaseModel):
    workspace_id: str
    workspace_name: str
    status: str
    error: Optional[str] = None


class AiWriterSchedulerResponse(BaseModel):
    message: str
    total_workspaces: Optional[int] = None
    processed: Optional[int] = None
    results: Optional[List[AiWriterSchedulerResult]] = None
