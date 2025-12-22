from __future__ import annotations

from typing import List, Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.core.auth import get_auth_token
from app.services import llm as llm_service

router = APIRouter(tags=["knowledge"])


class TasksKnowledgeChatRequest(BaseModel):
    question: str
    chatHistory: Optional[List[dict]] = None
    startDate: Optional[str] = None
    endDate: Optional[str] = None
    workspaceId: Optional[str] = None


@router.post("/tasks-knowledge-chat")
async def tasks_knowledge_chat(payload: TasksKnowledgeChatRequest, token: str | None = Depends(get_auth_token)):
    _ = token
    answer = await llm_service.answer_tasks_knowledge(payload.question, payload.chatHistory)
    return {"answer": answer}
