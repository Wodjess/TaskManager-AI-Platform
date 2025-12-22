from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, Depends

from backend.core.auth import get_auth_token

router = APIRouter(tags=["schedulers"])


@router.post("/ai-writer-scheduler")
async def ai_writer_scheduler(token: str | None = Depends(get_auth_token)):
    _ = token
    return {
        "message": "AI Writer Scheduler completed",
        "total_workspaces": 0,
        "results": [],
    }


@router.post("/auto-time-scheduler")
async def auto_time_scheduler(token: str | None = Depends(get_auth_token)):
    _ = token
    now = datetime.utcnow()
    return {
        "message": "Auto Time Scheduler completed",
        "date": now.strftime("%Y-%m-%d"),
        "server_time_utc": now.isoformat() + "Z",
        "total_workspaces": 0,
        "duration_ms": 0,
        "results": [],
    }


@router.post("/daily-summary-scheduler")
async def daily_summary_scheduler(token: str | None = Depends(get_auth_token)):
    _ = token
    return {
        "message": "Daily Summary Scheduler completed",
        "date": datetime.utcnow().strftime("%Y-%m-%d"),
        "total_workspaces": 0,
        "results": [],
    }
