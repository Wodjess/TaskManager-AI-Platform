from __future__ import annotations

from typing import List, Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.core.auth import get_auth_token
from app.services import git as git_service
from app.services import llm as llm_service

router = APIRouter(tags=["git"])


class RepoRequest(BaseModel):
    repo: str


class GithubCommitsRequest(BaseModel):
    repo: str
    branch: Optional[str] = None
    author: Optional[str] = None


class GitlabCommitsRequest(BaseModel):
    repo: str
    branch: str = "main"
    author: Optional[str] = None


class CommitFilesRequest(BaseModel):
    repo: str
    commitSha: str
    branch: Optional[str] = None


class ChatAboutCommitsRequest(BaseModel):
    username: str
    date: str
    question: str
    commits: List[dict]
    chatHistory: List[dict] = []
    workspaceId: Optional[str] = None


@router.post("/get-github-branches")
async def get_github_branches(payload: RepoRequest):
    branches = [branch.__dict__ for branch in await git_service.list_branches(payload.repo)]
    return {"branches": branches}


@router.post("/get-github-commits")
async def get_github_commits(payload: GithubCommitsRequest):
    commits = [
        commit.__dict__ for commit in await git_service.list_commits(payload.repo, payload.branch, payload.author)
    ]
    return {"commits": commits}


@router.post("/get-gitlab-branches")
async def get_gitlab_branches(payload: RepoRequest, token: str | None = Depends(get_auth_token)):
    _ = token
    branches = [branch.__dict__ for branch in await git_service.list_branches(payload.repo)]
    return {"branches": branches, "provider": "gitlab"}


@router.post("/get-gitlab-commits")
async def get_gitlab_commits(payload: GitlabCommitsRequest, token: str | None = Depends(get_auth_token)):
    _ = token
    commits = [
        commit.__dict__ for commit in await git_service.list_commits(payload.repo, payload.branch, payload.author)
    ]
    return {"commits": commits, "provider": "gitlab"}


@router.post("/get-gitlab-repos")
async def get_gitlab_repos(token: str | None = Depends(get_auth_token)):
    _ = token
    repos = [repo.__dict__ for repo in await git_service.list_repos()]
    return {"repos": repos, "provider": "gitlab"}


@router.post("/get-commit-files")
async def get_commit_files(payload: CommitFilesRequest, token: str | None = Depends(get_auth_token)):
    _ = token
    response = await git_service.get_commit_files(payload.repo, payload.commitSha, payload.branch)
    return {
        "files": [file.__dict__ for file in response.files],
        "commit": response.commit.__dict__,
        "buildScript": response.buildScript,
        "provider": response.provider,
    }


@router.post("/chat-about-commits")
async def chat_about_commits(payload: ChatAboutCommitsRequest, token: str | None = Depends(get_auth_token)):
    _ = token
    answer = await llm_service.answer_commits_chat(payload.question, payload.commits, payload.chatHistory)
    return {"answer": answer}
