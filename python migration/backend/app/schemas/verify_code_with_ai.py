from __future__ import annotations

from typing import List

from pydantic import BaseModel

from .common import CommitInfo


class VerifyCodeWithAiResponse(BaseModel):
    passed: bool
    confidence: float
    feedback: str
    issues: List[str]
    commitInfo: CommitInfo
