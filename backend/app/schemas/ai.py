from __future__ import annotations

from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class ChatMessage(BaseModel):
    role: str
    content: str


class ChatRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    task: str = Field(..., description="Action key")
    max_tokens: int = Field(500, alias="MaxTokens")
    workspace_uuid: UUID
    messages: list[ChatMessage] = Field(..., alias="Messages")


class ChatResponse(BaseModel):
    answer: str


class ChangeModelRequest(BaseModel):
    access_token: str
    workspace_uuid: UUID
    action_key: str
    model_name: str
    api_endpoint: str
    provider: str


class ChangeModelResponse(BaseModel):
    message: str
