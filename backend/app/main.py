import logging
from contextlib import asynccontextmanager
from datetime import datetime, timezone

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import or_, update

from app.api.v1.api import api_router
from app.core.config import settings
from app.db.models import FileFinderJob
from app.db.session import SessionLocal
from app.scheduler import start_scheduler, stop_scheduler

logger = logging.getLogger(__name__)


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


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Manage application lifespan - startup and shutdown events."""
    # Startup
    logger.info("Starting application...")
    await cleanup_stale_file_finder_jobs()
    start_scheduler()
    yield
    # Shutdown
    logger.info("Shutting down application...")
    stop_scheduler()


app = FastAPI(title="Task Manager API", lifespan=lifespan)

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
