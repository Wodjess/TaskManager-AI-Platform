from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class ChatHistoryMessage(BaseModel):
    model_config = ConfigDict(extra="ignore")

    role: str
    content: str


class EdgeDocumentationChatRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    question: str
    chat_history: list[ChatHistoryMessage] | None = Field(default=None, alias="chatHistory")
    workspace_id: str | None = Field(default=None, alias="workspaceId")


class EdgeDocumentationChatResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    answer: str
