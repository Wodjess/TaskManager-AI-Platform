from __future__ import annotations

from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class RepoBranch(BaseModel):
    branch_name: str


class RepoInfo(BaseModel):
    reponame: str
    branches: list[RepoBranch]


class ReposRequest(BaseModel):
    workspace_uuid: UUID
    user_access_token: str


class ReposResponse(BaseModel):
    repos: list[RepoInfo]


class CommitsRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    workspace_uuid: UUID
    user_access_token: str
    repo_name: str = Field(..., alias="Repo_name")
    branch_name: str = Field(..., alias="Branch_name")


class CommitInfo(BaseModel):
    id: str
    message: str
    author_name: str
    authored_date: str
    web_url: str


class FileTrustedExtension(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    extension_name: str = Field(..., alias="Extension_Name")
    file_limit: int


class FileRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    workspace_uuid: UUID
    commit_id: str
    trusted_extensions: list[FileTrustedExtension] = Field(
        default_factory=list,
        alias="Trusted_Extensions",
    )


class FileResponse(BaseModel):
    commit_info: str
