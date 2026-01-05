from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class ChatHistoryMessage(BaseModel):
    model_config = ConfigDict(extra="ignore")

    role: str
    content: str


class EdgeTasksKnowledgeChatRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    question: str
    chat_history: list[ChatHistoryMessage] | None = Field(default=None, alias="chatHistory")
    start_date: str | None = Field(default=None, alias="startDate")
    end_date: str | None = Field(default=None, alias="endDate")
    workspace_id: str | None = Field(default=None, alias="workspaceId")


class EdgeTasksKnowledgeChatResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    answer: str
