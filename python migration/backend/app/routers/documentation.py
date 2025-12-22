from __future__ import annotations

from typing import List, Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.core.auth import get_auth_token
from app.db import documentation as documentation_db
from app.services import llm as llm_service

router = APIRouter(tags=["documentation"])


class DocumentationChatRequest(BaseModel):
    question: str
    chatHistory: Optional[List[dict]] = None
    workspaceId: Optional[str] = None


class UpdateDocumentationRequest(BaseModel):
    days: Optional[int] = None
    date: Optional[str] = None
    workspaceId: Optional[str] = None


@router.post("/documentation-chat")
async def documentation_chat(payload: DocumentationChatRequest, token: str | None = Depends(get_auth_token)):
    _ = token
    answer = await llm_service.answer_documentation_chat(payload.question, payload.chatHistory)
    return {"answer": answer}


@router.post("/index-documentation")
async def index_documentation(token: str | None = Depends(get_auth_token)):
    _ = token
    return documentation_db.summarize_indexing(total=0, indexed=0, updated=0, deleted=0, errors=0)


@router.post("/update-documentation")
async def update_documentation(payload: UpdateDocumentationRequest, token: str | None = Depends(get_auth_token)):
    _ = token
    _ = payload
    return documentation_db.create_update_job(files_found=0)


@router.post("/full-project-documentation")
async def full_project_documentation(token: str | None = Depends(get_auth_token)):
    _ = token
    return documentation_db.create_full_scan_job()


@router.post("/process-documentation-queue")
async def process_documentation_queue(token: str | None = Depends(get_auth_token)):
    _ = token
    return documentation_db.process_queue_item(file_path=None)
