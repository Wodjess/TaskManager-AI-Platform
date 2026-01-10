"""
Scheduler status and manual trigger endpoints.
"""

from fastapi import APIRouter, Depends

from app.core.deps import require_super_admin
from app.scheduler import (
    get_scheduler_status,
    run_ai_writer_scheduler,
    run_auto_time_scheduler,
    run_daily_summary_scheduler,
    run_work_reminder_scheduler,
)

router = APIRouter(prefix="/scheduler", tags=["scheduler"])


@router.get("/status")
async def scheduler_status(_: None = Depends(require_super_admin)):
    """Get scheduler status, jobs, and recent history. Super admin only."""
    return get_scheduler_status()


@router.post("/trigger/auto-time")
async def trigger_auto_time(_: None = Depends(require_super_admin)):
    """Manually trigger auto-time-scheduler. Super admin only."""
    result = await run_auto_time_scheduler()
    return result


@router.post("/trigger/daily-summary")
async def trigger_daily_summary(_: None = Depends(require_super_admin)):
    """Manually trigger daily-summary-scheduler. Super admin only."""
    result = await run_daily_summary_scheduler()
    return result


@router.post("/trigger/ai-writer")
async def trigger_ai_writer(_: None = Depends(require_super_admin)):
    """Manually trigger ai-writer-scheduler. Super admin only."""
    result = await run_ai_writer_scheduler()
    return result


@router.post("/trigger/work-reminder")
async def trigger_work_reminder(_: None = Depends(require_super_admin)):
    """Manually trigger work-reminder-scheduler. Super admin only."""
    result = await run_work_reminder_scheduler()
    return result
