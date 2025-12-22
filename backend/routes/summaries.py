from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from backend.core.auth import get_auth_token

router = APIRouter(tags=["summaries"])


class SummarizeDailyWorkRequest(BaseModel):
    date: Optional[str] = None
    force: Optional[bool] = None
    workspaceId: str


@router.post("/summarize-daily-work")
async def summarize_daily_work(payload: SummarizeDailyWorkRequest, token: str | None = Depends(get_auth_token)):
    _ = token
    return {
        "date": payload.date or "",
        "users": [],
        "users_without_commits": [],
        "unmatched_commits": [],
        "cached": False,
        "updated_at": "",
    }
