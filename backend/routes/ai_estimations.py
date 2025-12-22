from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from backend.core.auth import get_auth_token
from backend.services import llm as llm_service

router = APIRouter(tags=["ai_estimations"])


class EstimateCommitHoursRequest(BaseModel):
    date: Optional[str] = None
    userId: Optional[str] = None
    force: Optional[bool] = None
    workspaceId: str


class EstimateTaskHoursRequest(BaseModel):
    title: str
    description: Optional[str] = None
    taskId: Optional[str] = None
    workspaceId: Optional[str] = None


@router.post("/estimate-commit-hours")
async def estimate_commit_hours(payload: EstimateCommitHoursRequest, token: str | None = Depends(get_auth_token)):
    _ = token
    results = llm_service.estimate_commit_hours()
    return {"success": True, "date": payload.date or "", "results": results}


@router.post("/estimate-task-hours")
async def estimate_task_hours(payload: EstimateTaskHoursRequest, token: str | None = Depends(get_auth_token)):
    _ = token
    _ = payload
    hours = llm_service.estimate_task_hours()
    return {"hours": hours, "taskId": payload.taskId}
