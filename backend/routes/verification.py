from __future__ import annotations

from typing import List, Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from backend.core.auth import get_auth_token
from backend.db import verification as verification_db
from backend.services import llm as llm_service

router = APIRouter(tags=["verification"])


class StartVerificationRequest(BaseModel):
    repo: str
    commitSha: str
    taskDescription: str
    taskId: Optional[str] = None
    workspaceId: Optional[str] = None


class CheckVerificationRequest(BaseModel):
    jobId: str


class ContinueVerificationChatRequest(BaseModel):
    messages: List[dict]
    originalContext: Optional[str] = None
    workspaceId: Optional[str] = None


class VerifyCodeRequest(BaseModel):
    repo: str
    commitSha: str
    taskDescription: str
    taskId: Optional[str] = None
    workspaceId: Optional[str] = None


class ProcessVerificationQueueRequest(BaseModel):
    jobId: Optional[str] = None
    limit: Optional[int] = None


@router.post("/start-verification")
async def start_verification(payload: StartVerificationRequest, token: str | None = Depends(get_auth_token)):
    _ = token
    _ = payload
    return verification_db.create_verification_job()


@router.post("/check-verification")
async def check_verification(payload: CheckVerificationRequest, token: str | None = Depends(get_auth_token)):
    _ = token
    return verification_db.get_verification_status(payload.jobId)


@router.post("/continue-verification-chat")
async def continue_verification_chat(
    payload: ContinueVerificationChatRequest,
    token: str | None = Depends(get_auth_token),
):
    _ = token
    _ = payload
    response_text = llm_service.continue_verification_chat()
    return {"response": response_text}


@router.post("/verify-code-with-ai")
async def verify_code_with_ai(payload: VerifyCodeRequest, token: str | None = Depends(get_auth_token)):
    _ = token
    _ = payload
    result = llm_service.verify_code()
    return {
        "passed": result.passed,
        "confidence": result.confidence,
        "feedback": result.feedback,
        "issues": result.issues,
        "commitInfo": result.commitInfo,
    }


@router.post("/process-verification-queue")
async def process_verification_queue(
    payload: ProcessVerificationQueueRequest | None = None,
    token: str | None = Depends(get_auth_token),
):
    _ = token
    if payload:
        job_id = payload.jobId
        limit = payload.limit or 5
    else:
        job_id = None
        limit = 5
    return verification_db.process_verification_queue(job_id=job_id, limit=limit)
