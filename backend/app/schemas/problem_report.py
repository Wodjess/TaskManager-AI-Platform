from __future__ import annotations

from datetime import datetime
from pydantic import BaseModel


class ProblemReportItem(BaseModel):
    id: str
    task_id: str
    task_title: str | None
    task_deadline: datetime | None
    reporter_id: str
    reporter_name: str | None
    assigned_admin_id: str
    assigned_admin_name: str | None
    summary: str
    details: str | None
    status: str
    created_at: datetime
    resolved_at: datetime | None = None
    resolution_note: str | None = None


class ProblemReportListResponse(BaseModel):
    reports: list[ProblemReportItem]


class ResolveProblemReportRequest(BaseModel):
    report_id: str
    workspace_id: str | None = None
    resolution_note: str | None = None
