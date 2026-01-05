from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class EdgeSummarizeDailyWorkRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    date: str | None = None
    force: bool = False
    workspace_id: str | None = Field(default=None, alias="workspaceId")


class DailyCommit(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    sha: str
    message: str
    repo: str
    branch: str
    date: str
    author_login: str
    author_name: str
    diff: str | None = None


class DailyUserSummary(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    username: str
    full_name: str
    commits_count: int
    repos_touched: list[str]
    commits: list[DailyCommit]
    summary: str


class EdgeSummarizeDailyWorkResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    date: str
    users: list[DailyUserSummary]
    users_without_commits: list[str]
    unmatched_commits: list[DailyCommit]
    cached: bool
    updated_at: str
