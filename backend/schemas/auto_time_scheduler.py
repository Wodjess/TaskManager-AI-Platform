from __future__ import annotations

from typing import List, Optional

from pydantic import BaseModel

from .estimate_commit_hours import EstimateCommitHoursResult


class AutoTimeSchedulerResult(BaseModel):
    workspace_id: str
    workspace_name: str
    status: str
    error: Optional[str] = None
    success: Optional[bool] = None
    message: Optional[str] = None
    date: Optional[str] = None
    results: Optional[List[EstimateCommitHoursResult]] = None


class AutoTimeSchedulerResponse(BaseModel):
    message: str
    date: str
    server_time_utc: str
    total_workspaces: int
    duration_ms: int
    results: List[AutoTimeSchedulerResult]
