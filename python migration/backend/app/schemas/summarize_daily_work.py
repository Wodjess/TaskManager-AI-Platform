from __future__ import annotations

from typing import List, Optional

from pydantic import BaseModel


class DailySummaryCommit(BaseModel):
    sha: str
    message: str
    repo: str
    branch: str
    date: str
    author_login: Optional[str] = None
    author_name: Optional[str] = None
    diff: Optional[str] = None


class DailySummaryUser(BaseModel):
    username: str
    full_name: str
    commits_count: int
    repos_touched: List[str]
    commits: List[DailySummaryCommit]
    summary: str


class SummarizeDailyWorkResponse(BaseModel):
    date: str
    users: List[DailySummaryUser]
    users_without_commits: List[str]
    unmatched_commits: List[DailySummaryCommit]
    cached: bool
    updated_at: str
