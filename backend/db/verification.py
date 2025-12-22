from __future__ import annotations

import datetime as dt
import uuid
from typing import Any, Dict


def create_verification_job() -> Dict[str, Any]:
    return {
        "jobId": str(uuid.uuid4()),
        "status": "pending",
        "message": "Verification started in background",
    }


def get_verification_status(job_id: str) -> Dict[str, Any]:
    now = dt.datetime.utcnow().isoformat() + "Z"
    return {
        "jobId": job_id,
        "status": "pending",
        "result": None,
        "errorMessage": None,
        "createdAt": now,
        "updatedAt": now,
        "completedAt": None,
    }


def process_verification_queue(job_id: str | None = None, limit: int = 5) -> Dict[str, Any]:
    _ = job_id
    return {"processed": 0, "limit": limit}
