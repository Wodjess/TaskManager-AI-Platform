from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class ChatHistoryMessage(BaseModel):
    model_config = ConfigDict(extra="ignore")

    role: str
    content: str


class CommitItem(BaseModel):
    model_config = ConfigDict(extra="ignore")

    sha: str
    message: str
    date: str
    author: str
    repository: str
    branch: str
    diff: str | None = None


class EdgeChatAboutCommitsRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    username: str
    date: str
    question: str
    commits: list[CommitItem]
    chat_history: list[ChatHistoryMessage] | None = Field(default=None, alias="chatHistory")
    workspace_id: str | None = Field(default=None, alias="workspaceId")


class EdgeChatAboutCommitsResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    answer: str
