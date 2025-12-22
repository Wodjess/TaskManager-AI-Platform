from __future__ import annotations

from typing import List, Optional

from pydantic import BaseModel


class DailySummarySchedulerResult(BaseModel):
    workspace_id: str
    workspace_name: str
    status: str
    error: Optional[str] = None


class DailySummarySchedulerResponse(BaseModel):
    message: str
    date: Optional[str] = None
    total_workspaces: Optional[int] = None
    processed: Optional[int] = None
    results: Optional[List[DailySummarySchedulerResult]] = None
