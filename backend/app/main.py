import asyncio
import logging
import os
from contextlib import asynccontextmanager
from datetime import datetime, timezone

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import or_, update

from app.api.v1.api import api_router
from app.core.config import settings
from app.db.models import FileFinderJob, Task
from app.db.session import SessionLocal
from app.scheduler import start_scheduler, stop_scheduler
from app.services.git_webhook_setup import setup_webhooks_for_all_workspaces
from app.services.task_completion_estimation import cleanup_stale_task_completion_jobs

logger = logging.getLogger(__name__)

_telegram_bot_task = None


async def cleanup_stale_file_finder_jobs():
    """Mark any pending/processing file finder jobs as failed on startup.

    These jobs were interrupted by server restart and will never complete.
    """
    async with SessionLocal() as session:
        result = await session.execute(
            update(FileFinderJob)
            .where(
                or_(
                    FileFinderJob.status == "pending",
                    FileFinderJob.status == "processing",
                )
            )
            .values(
                status="failed",
                error_message="Job interrupted by server restart",
                updated_at=datetime.now(timezone.utc),
            )
        )
        await session.commit()

        if result.rowcount > 0:
            logger.info(f"Cleaned up {result.rowcount} stale file finder job(s)")


async def cleanup_stale_task_completion_estimation_jobs():
    """Mark interrupted task completion estimation jobs as failed on startup."""
    cleaned = await cleanup_stale_task_completion_jobs()
    if cleaned > 0:
        logger.info(f"Cleaned up {cleaned} stale task completion estimation job(s)")


async def reset_ai_verification_cooldowns():
    """Reset AI verification cooldown timestamps on startup."""
    async with SessionLocal() as session:
        result = await session.execute(
            update(Task)
            .where(Task.last_ai_verification_at.isnot(None))
            .values(last_ai_verification_at=None)
        )
        await session.commit()
        if result.rowcount > 0:
            logger.info(f"Reset AI verification cooldowns for {result.rowcount} task(s)")


async def start_telegram_bot():
    """Start Telegram bot in background."""
    global _telegram_bot_task
    
    telegram_token = os.getenv("TELEGRAM_BOT_TOKEN", "")
    if not telegram_token:
        logger.info("TELEGRAM_BOT_TOKEN not set, skipping Telegram bot")
        return
    
    try:
        from app.telegram.bot import run_bot
        _telegram_bot_task = asyncio.create_task(run_bot())
        logger.info("Telegram bot started")
    except Exception as e:
        logger.error(f"Failed to start Telegram bot: {e}")


async def stop_telegram_bot():
    """Stop Telegram bot."""
    global _telegram_bot_task
    
    if _telegram_bot_task:
        _telegram_bot_task.cancel()
        try:
            await _telegram_bot_task
        except asyncio.CancelledError:
            pass
        logger.info("Telegram bot stopped")


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Manage application lifespan - startup and shutdown events."""
    # Startup
    logger.info("Starting application...")
    await cleanup_stale_file_finder_jobs()
    await cleanup_stale_task_completion_estimation_jobs()
    await reset_ai_verification_cooldowns()
    start_scheduler()
    await start_telegram_bot()
    asyncio.create_task(setup_webhooks_for_all_workspaces())
    yield
    # Shutdown
    logger.info("Shutting down application...")
    await stop_telegram_bot()
    stop_scheduler()


app = FastAPI(title="Task Manager API", lifespan=lifespan, docs_url=None)

if settings.jwt_secret_key == "change-me":
    logger.warning("JWT_SECRET_KEY is set to the insecure default 'change-me'.")

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_origins,
    # Bearer-token auth: credentials are not required for CORS.
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
async def health() -> dict:
    return {"status": "ok"}


app.include_router(api_router, prefix="/api/v1")
