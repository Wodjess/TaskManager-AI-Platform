from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import VerificationJob


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


async def create_verification_job(
    db: AsyncSession,
    *,
    repo: str,
    commit_sha: str,
    task_description: str,
    task_id: Optional[str] = None,
) -> Dict[str, Any]:
    job = VerificationJob(
        repo=repo,
        commit_sha=commit_sha,
        task_description=task_description,
        task_id=task_id,
        status="pending",
    )
    db.add(job)
    await db.commit()
    await db.refresh(job)
    return {
        "jobId": job.id,
        "status": job.status,
        "message": "Verification started in background",
    }


async def get_verification_status(db: AsyncSession, job_id: str) -> Dict[str, Any]:
    result = await db.execute(select(VerificationJob).where(VerificationJob.id == job_id))
    job = result.scalar_one_or_none()
    now = _utc_now().isoformat()
    if not job:
        return {
            "jobId": job_id,
            "status": "not_found",
            "result": None,
            "errorMessage": "Job not found",
            "createdAt": now,
            "updatedAt": now,
            "completedAt": None,
        }
    return {
        "jobId": job.id,
        "status": job.status,
        "result": None,
        "errorMessage": None,
        "createdAt": job.created_at.isoformat(),
        "updatedAt": job.updated_at.isoformat(),
        "completedAt": None,
    }
