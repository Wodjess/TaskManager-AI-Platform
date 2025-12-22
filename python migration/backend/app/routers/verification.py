from __future__ import annotations

from typing import List, Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import get_auth_token
from app.db import verification as verification_db
from app.db.session import get_session
from app.services import git as git_service
from app.services import llm as llm_service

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


@router.post("/start-verification")
async def start_verification(
    payload: StartVerificationRequest,
    token: str | None = Depends(get_auth_token),
    db: AsyncSession = Depends(get_session),
):
    _ = token
    return await verification_db.create_verification_job(
        db,
        repo=payload.repo,
        commit_sha=payload.commitSha,
        task_description=payload.taskDescription,
        task_id=payload.taskId,
    )


@router.post("/check-verification")
async def check_verification(
    payload: CheckVerificationRequest,
    token: str | None = Depends(get_auth_token),
    db: AsyncSession = Depends(get_session),
):
    _ = token
    return await verification_db.get_verification_status(db, payload.jobId)


@router.post("/continue-verification-chat")
async def continue_verification_chat(
    payload: ContinueVerificationChatRequest,
    token: str | None = Depends(get_auth_token),
):
    _ = token
    response_text = await llm_service.continue_verification_chat(payload.messages)
    return {"response": response_text}


@router.post("/verify-code-with-ai")
async def verify_code_with_ai(payload: VerifyCodeRequest, token: str | None = Depends(get_auth_token)):
    _ = token
    commit_response = await git_service.get_commit_files(payload.repo, payload.commitSha, None)
    result = await llm_service.verify_code(
        payload.taskDescription,
        {
            "message": commit_response.commit.message,
            "author": commit_response.commit.author,
            "date": commit_response.commit.date,
            "filesChanged": len(commit_response.files),
        },
        [file.__dict__ for file in commit_response.files],
    )
    return {
        "passed": result.passed,
        "confidence": result.confidence,
        "feedback": result.feedback,
        "issues": result.issues,
        "commitInfo": result.commitInfo,
    }
