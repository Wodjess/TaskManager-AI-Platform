"""
APScheduler-based task scheduler for automated time tracking and daily summaries.
Runs tasks at scheduled times (server timezone GMT+3).
"""

import logging
from datetime import datetime
from typing import Any

import httpx
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger

from app.core.config import settings

logger = logging.getLogger(__name__)

# Store last run results for status endpoint
scheduler_history: list[dict[str, Any]] = []
MAX_HISTORY = 50

scheduler = AsyncIOScheduler(timezone="Europe/Moscow")


async def _call_endpoint(endpoint: str, name: str) -> dict[str, Any]:
    """Call an internal API endpoint with CRON_SECRET authorization."""
    result = {
        "task": name,
        "endpoint": endpoint,
        "started_at": datetime.now().isoformat(),
        "status": "pending",
        "response": None,
        "error": None,
    }
    
    try:
        # Get CRON_SECRET - try env first, then use a default for internal calls
        cron_secret = settings.cron_secret
        if not cron_secret:
            logger.warning(f"CRON_SECRET not set, skipping {name}")
            result["status"] = "skipped"
            result["error"] = "CRON_SECRET not configured"
            return result
        
        # Build internal URL - use localhost since we're calling ourselves
        base_url = "http://127.0.0.1:8000/api/v1"
        url = f"{base_url}{endpoint}"
        
        headers = {
            "Content-Type": "application/json",
            "x-cron-secret": cron_secret,
        }
        
        logger.info(f"Scheduler: Starting {name} -> {endpoint}")
        
        async with httpx.AsyncClient(timeout=300.0) as client:
            response = await client.post(url, headers=headers, json={})
            result["response"] = {
                "status_code": response.status_code,
                "body": response.json() if response.status_code == 200 else response.text,
            }
            result["status"] = "success" if response.status_code == 200 else "error"
            
            if response.status_code == 200:
                logger.info(f"Scheduler: {name} completed successfully")
            else:
                logger.error(f"Scheduler: {name} failed with status {response.status_code}")
                
    except Exception as e:
        logger.exception(f"Scheduler: {name} failed with exception")
        result["status"] = "error"
        result["error"] = str(e)
    
    result["finished_at"] = datetime.now().isoformat()
    
    # Store in history
    scheduler_history.insert(0, result)
    if len(scheduler_history) > MAX_HISTORY:
        scheduler_history.pop()
    
    return result


async def run_auto_time_scheduler():
    """Run auto-time-scheduler to estimate commit hours for all workspaces."""
    return await _call_endpoint("/edge/auto-time-scheduler", "auto-time-scheduler")


async def run_daily_summary_scheduler():
    """Run daily-summary-scheduler to generate daily summaries for all workspaces."""
    return await _call_endpoint("/edge/daily-summary-scheduler", "daily-summary-scheduler")


def setup_scheduler():
    """Configure and start the scheduler with all jobs."""
    # Auto Time Scheduler - runs at 23:00 Moscow time (GMT+3)
    scheduler.add_job(
        run_auto_time_scheduler,
        CronTrigger(hour=23, minute=0, timezone="Europe/Moscow"),
        id="auto_time_scheduler",
        name="Auto Time Scheduler (23:00 MSK)",
        replace_existing=True,
    )
    
    # Daily Summary Scheduler - runs at 23:30 Moscow time (GMT+3)
    scheduler.add_job(
        run_daily_summary_scheduler,
        CronTrigger(hour=23, minute=30, timezone="Europe/Moscow"),
        id="daily_summary_scheduler",
        name="Daily Summary Scheduler (23:30 MSK)",
        replace_existing=True,
    )
    
    logger.info("Scheduler configured with jobs:")
    for job in scheduler.get_jobs():
        logger.info(f"  - {job.name}: next run at {job.next_run_time}")


def start_scheduler():
    """Start the scheduler."""
    if not scheduler.running:
        setup_scheduler()
        scheduler.start()
        logger.info("Scheduler started")


def stop_scheduler():
    """Stop the scheduler gracefully."""
    if scheduler.running:
        scheduler.shutdown(wait=False)
        logger.info("Scheduler stopped")


def get_scheduler_status() -> dict[str, Any]:
    """Get current scheduler status and job information."""
    jobs = []
    for job in scheduler.get_jobs():
        jobs.append({
            "id": job.id,
            "name": job.name,
            "next_run_time": job.next_run_time.isoformat() if job.next_run_time else None,
        })
    
    return {
        "running": scheduler.running,
        "jobs": jobs,
        "history": scheduler_history[:10],  # Last 10 runs
    }
