from __future__ import annotations

from typing import List, Optional

from pydantic import BaseModel


class EstimateCommitHoursResult(BaseModel):
    userId: str
    username: str
    status: str
    reason: Optional[str] = None
    hours: Optional[float] = None
    reasoning: Optional[str] = None
    commitsCount: Optional[int] = None
    error: Optional[str] = None


class EstimateCommitHoursResponse(BaseModel):
    success: bool
    date: Optional[str] = None
    message: Optional[str] = None
    results: Optional[List[EstimateCommitHoursResult]] = None
