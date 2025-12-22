from __future__ import annotations

import base64
from dataclasses import dataclass
from typing import List, Optional
from urllib.parse import quote

import httpx

from app.core.config import settings


@dataclass
class Branch:
    name: str
    sha: str


@dataclass
class Commit:
    sha: str
    message: str
    author: str
    authorEmail: str
    date: str


@dataclass
class Repo:
    name: str
    full_name: Optional[str] = None


@dataclass
class CommitFile:
    filename: str
    status: str
    content: Optional[str]
    additions: int
    deletions: int
    patch: Optional[str]


@dataclass
class CommitInfo:
    sha: str
    message: str
    author: str
    date: str
    url: str
    branch: str


@dataclass
class CommitFilesResponse:
    files: List[CommitFile]
    commit: CommitInfo
    buildScript: Optional[str]
    provider: str


@dataclass
class GitProvider:
    type: str
    token: str
    base_url: str


def determine_git_provider() -> Optional[GitProvider]:
    if settings.gitlab_token != "changeme" and settings.gitlab_url:
        return GitProvider(type="gitlab", token=settings.gitlab_token, base_url=settings.gitlab_url.rstrip("/"))
    if settings.github_token != "changeme":
        return GitProvider(type="github", token=settings.github_token, base_url="https://api.github.com")
    return None


def require_git_provider() -> GitProvider:
    provider = determine_git_provider()
    if not provider:
        raise RuntimeError(
            "Git provider credentials are not configured. Set GITLAB_TOKEN and GITLAB_URL or GITHUB_TOKEN."
        )
    return provider


async def _fetch_json(url: str, headers: dict) -> list | dict:
    async with httpx.AsyncClient(timeout=30) as client:
        response = await client.get(url, headers=headers)
    response.raise_for_status()
    return response.json()


async def list_repos() -> List[Repo]:
    provider = require_git_provider()
    if provider.type == "gitlab":
        data = await _fetch_json(
            f"{provider.base_url}/api/v4/projects?min_access_level=10&per_page=100&order_by=last_activity_at",
            {"PRIVATE-TOKEN": provider.token},
        )
        return [Repo(name=repo["name"], full_name=repo["path_with_namespace"]) for repo in data]
    data = await _fetch_json(
        f"{provider.base_url}/user/repos?per_page=100&sort=updated",
        {
            "Authorization": f"Bearer {provider.token}",
            "Accept": "application/vnd.github.v3+json",
            "User-Agent": "Task-Manager",
        },
    )
    return [Repo(name=repo["name"], full_name=repo["full_name"]) for repo in data]


async def list_branches(repo: str) -> List[Branch]:
    provider = require_git_provider()
    if provider.type == "gitlab":
        encoded_repo = quote(repo, safe="")
        data = await _fetch_json(
            f"{provider.base_url}/api/v4/projects/{encoded_repo}/repository/branches?per_page=100",
            {"PRIVATE-TOKEN": provider.token},
        )
        return [Branch(name=branch["name"], sha=branch.get("commit", {}).get("id", "")) for branch in data]
    data = await _fetch_json(
        f"{provider.base_url}/repos/{repo}/branches?per_page=100",
        {
            "Authorization": f"Bearer {provider.token}",
            "Accept": "application/vnd.github.v3+json",
            "User-Agent": "Task-Manager",
        },
    )
    return [Branch(name=branch["name"], sha=branch.get("commit", {}).get("sha", "")) for branch in data]


async def list_commits(repo: str, branch: Optional[str] = None, author: Optional[str] = None) -> List[Commit]:
    provider = require_git_provider()
    if provider.type == "gitlab":
        encoded_repo = quote(repo, safe="")
        ref = branch or "main"
        url = f"{provider.base_url}/api/v4/projects/{encoded_repo}/repository/commits?ref_name={quote(ref)}&per_page=20"
        data = await _fetch_json(url, {"PRIVATE-TOKEN": provider.token})
        return [
            Commit(
                sha=commit["id"],
                message=commit["message"],
                author=commit["author_name"],
                authorEmail=commit.get("author_email", ""),
                date=commit["authored_date"],
            )
            for commit in data
        ]
    ref = branch or "main"
    url = f"{provider.base_url}/repos/{repo}/commits?sha={quote(ref)}&per_page=20"
    if author:
        url = f"{url}&author={quote(author)}"
    data = await _fetch_json(
        url,
        {
            "Authorization": f"Bearer {provider.token}",
            "Accept": "application/vnd.github.v3+json",
            "User-Agent": "Task-Manager",
        },
    )
    return [
        Commit(
            sha=commit["sha"],
            message=commit.get("commit", {}).get("message", ""),
            author=commit.get("commit", {}).get("author", {}).get("name", ""),
            authorEmail=commit.get("commit", {}).get("author", {}).get("email", ""),
            date=commit.get("commit", {}).get("author", {}).get("date", ""),
        )
        for commit in data
    ]


async def _fetch_commit_diff(provider: GitProvider, repo: str, commit_sha: str) -> list:
    if provider.type == "gitlab":
        encoded_repo = quote(repo, safe="")
        return await _fetch_json(
            f"{provider.base_url}/api/v4/projects/{encoded_repo}/repository/commits/{commit_sha}/diff",
            {"PRIVATE-TOKEN": provider.token},
        )
    data = await _fetch_json(
        f"{provider.base_url}/repos/{repo}/commits/{commit_sha}",
        {
            "Authorization": f"Bearer {provider.token}",
            "Accept": "application/vnd.github.v3+json",
            "User-Agent": "Task-Manager",
        },
    )
    return data.get("files", [])


async def _fetch_commit_metadata(provider: GitProvider, repo: str, commit_sha: str) -> dict:
    if provider.type == "gitlab":
        encoded_repo = quote(repo, safe="")
        return await _fetch_json(
            f"{provider.base_url}/api/v4/projects/{encoded_repo}/repository/commits/{commit_sha}",
            {"PRIVATE-TOKEN": provider.token},
        )
    return await _fetch_json(
        f"{provider.base_url}/repos/{repo}/commits/{commit_sha}",
        {
            "Authorization": f"Bearer {provider.token}",
            "Accept": "application/vnd.github.v3+json",
            "User-Agent": "Task-Manager",
        },
    )


async def _fetch_file_content(provider: GitProvider, repo: str, file_path: str, ref: str) -> Optional[str]:
    if provider.type == "gitlab":
        encoded_repo = quote(repo, safe="")
        encoded_path = quote(file_path, safe="")
        try:
            data = await _fetch_json(
                f"{provider.base_url}/api/v4/projects/{encoded_repo}/repository/files/{encoded_path}?ref={quote(ref)}",
                {"PRIVATE-TOKEN": provider.token},
            )
        except httpx.HTTPStatusError:
            return None
        content = data.get("content", "")
        if data.get("encoding") == "base64":
            try:
                return base64.b64decode(content).decode("utf-8")
            except Exception:
                return content
        return content
    encoded_path = quote(file_path, safe="")
    try:
        data = await _fetch_json(
            f"{provider.base_url}/repos/{repo}/contents/{encoded_path}?ref={quote(ref)}",
            {
                "Authorization": f"Bearer {provider.token}",
                "Accept": "application/vnd.github.v3+json",
                "User-Agent": "Task-Manager",
            },
        )
    except httpx.HTTPStatusError:
        return None
    if data.get("encoding") == "base64":
        try:
            return base64.b64decode(data.get("content", "")).decode("utf-8")
        except Exception:
            return data.get("content")
    return None


async def get_commit_files(repo: str, commit_sha: str, branch: Optional[str]) -> CommitFilesResponse:
    provider = require_git_provider()
    diffs = await _fetch_commit_diff(provider, repo, commit_sha)
    metadata = await _fetch_commit_metadata(provider, repo, commit_sha)
    files: List[CommitFile] = []
    for diff in diffs:
        if provider.type == "gitlab":
            filename = diff.get("new_path") or diff.get("old_path") or ""
            patch = diff.get("diff")
            status = "removed" if diff.get("deleted_file") else "added" if diff.get("new_file") else "modified"
            additions = patch.count("\n+") if patch else 0
            deletions = patch.count("\n-") if patch else 0
            content = await _fetch_file_content(provider, repo, filename, commit_sha)
        else:
            filename = diff.get("filename", "")
            patch = diff.get("patch")
            status = diff.get("status", "modified")
            additions = diff.get("additions", 0)
            deletions = diff.get("deletions", 0)
            content = await _fetch_file_content(provider, repo, filename, commit_sha)
        files.append(
            CommitFile(
                filename=filename,
                status=status,
                content=content,
                additions=additions,
                deletions=deletions,
                patch=patch,
            )
        )
    if provider.type == "gitlab":
        message = metadata.get("message", "")
        author = metadata.get("author_name", "")
        date = metadata.get("authored_date", "")
        url = metadata.get("web_url", "")
    else:
        message = metadata.get("commit", {}).get("message", "")
        author = metadata.get("commit", {}).get("author", {}).get("name", "")
        date = metadata.get("commit", {}).get("author", {}).get("date", "")
        url = metadata.get("html_url", "")
    commit_info = CommitInfo(
        sha=commit_sha,
        message=message,
        author=author,
        date=date,
        url=url,
        branch=branch or "unknown",
    )
    return CommitFilesResponse(files=files, commit=commit_info, buildScript=None, provider=provider.type)
