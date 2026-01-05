from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class EdgeWorkspaceRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    workspace_id: str | None = Field(default=None, alias="workspaceId")


class EdgeRepoRequest(EdgeWorkspaceRequest):
    repo: str


class EdgeCommitsRequest(EdgeRepoRequest):
    branch: str | None = None
    author: str | None = None


class EdgeCommitFilesRequest(EdgeRepoRequest):
    commit_sha: str = Field(..., alias="commitSha")
    branch: str | None = None


class EdgeRepo(BaseModel):
    name: str
    full_name: str
    description: str | None
    default_branch: str
    visibility: str | None = None
    last_activity_at: str | None = None


class EdgeBranch(BaseModel):
    name: str
    sha: str


class EdgeCommit(BaseModel):
    sha: str
    message: str
    author: str
    date: str
    url: str | None = None


class EdgeFile(BaseModel):
    filename: str
    status: str
    content: str | None = None
    additions: int
    deletions: int
    patch: str | None = None


class EdgeCommitInfo(BaseModel):
    sha: str
    message: str
    author: str
    date: str
    url: str
    branch: str


class EdgeReposResponse(BaseModel):
    repos: list[EdgeRepo]
    provider: str


class EdgeBranchesResponse(BaseModel):
    branches: list[EdgeBranch]
    provider: str


class EdgeCommitsResponse(BaseModel):
    commits: list[EdgeCommit]
    provider: str


class EdgeCommitFilesResponse(BaseModel):
    files: list[EdgeFile]
    commit: EdgeCommitInfo
    buildScript: str | None
    provider: str
