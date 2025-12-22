from __future__ import annotations

from typing import Optional

from pydantic import BaseModel


class ErrorResponse(BaseModel):
    error: str


class MessageResponse(BaseModel):
    message: str


class Commit(BaseModel):
    sha: str
    message: str
    author: str
    date: str
    authorEmail: Optional[str] = None
    repository: Optional[str] = None
    branch: Optional[str] = None
    diff: Optional[str] = None
    url: Optional[str] = None


class Branch(BaseModel):
    name: str
    sha: str


class ChatMessage(BaseModel):
    role: str
    content: str


class CommitInfo(BaseModel):
    sha: Optional[str] = None
    message: Optional[str] = None
    author: Optional[str] = None
    date: Optional[str] = None
    url: Optional[str] = None
    branch: Optional[str] = None
    filesChanged: Optional[int] = None


class GitRepo(BaseModel):
    name: str
    full_name: str
    description: Optional[str] = None
    default_branch: str
    visibility: Optional[str] = None
    last_activity_at: Optional[str] = None
