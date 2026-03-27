from __future__ import annotations

import base64
import os
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from urllib.parse import quote

import httpx
from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.db.models.workspace_secret import WorkspaceSecret

GITHUB_API_BASE = "https://api.github.com"


@dataclass(frozen=True)
class GitProviderConfig:
    provider: str
    token: str
    base_url: str | None = None


def _similarity_ratio(a: str, b: str) -> float:
    """Calculate similarity ratio between two strings (0.0 - 1.0)."""
    from difflib import SequenceMatcher
    return SequenceMatcher(None, a.lower(), b.lower()).ratio()


def _gitlab_web_base(api_url: str) -> str:
    """
    Convert GitLab API URL to web URL.
    Example: https://git.swifttask.ru/api/v4 → https://git.swifttask.ru
    """
    if api_url.endswith("/api/v4"):
        return api_url[:-len("/api/v4")]
    return api_url


class GitProviderService:
    # Threshold for fuzzy matching repository names (60%)
    SIMILARITY_THRESHOLD = 0.6
    
    def __init__(self, db: AsyncSession) -> None:
        self.db = db
        # Stores message if fuzzy match was used instead of exact match
        self._last_fuzzy_match: str | None = None
    
    def get_fuzzy_match_message(self) -> str | None:
        """Get and clear fuzzy match message if a similar repo was used."""
        msg = self._last_fuzzy_match
        self._last_fuzzy_match = None
        return msg

    @staticmethod
    def _is_email(value: str | None) -> bool:
        return bool(value and "@" in value)

    @staticmethod
    def _normalize_email(value: str | None) -> str:
        return (value or "").strip().lower()

    @staticmethod
    def _decode_base64_text_content(content: str | None) -> str | None:
        if not content:
            return None
        try:
            raw_bytes = base64.b64decode(content)
        except Exception:
            return None
        if b"\x00" in raw_bytes:
            # Binary blob (for example png/jpg) should not be treated as text.
            return None
        return raw_bytes.decode("utf-8", errors="replace")

    async def get_provider_config(self, workspace_id: str) -> GitProviderConfig:
        return await self._resolve_provider(workspace_id)

    async def get_file_content_raw(
        self,
        workspace_id: str,
        repo: str,
        file_path: str,
        branch: str,
    ) -> bytes | None:
        """Get raw binary content of a file (for PDF, DOCX, XLSX)."""
        provider = await self._resolve_provider(workspace_id)
        timeout = httpx.Timeout(30.0)

        if provider.provider == "github":
            async with httpx.AsyncClient(timeout=timeout) as client:
                return await self._get_github_file_content_raw(
                    client, provider.token, repo, file_path, branch
                )
        if provider.provider == "gitlab":
            async with httpx.AsyncClient(timeout=timeout) as client:
                project = await self._find_gitlab_project(
                    client, provider.token, provider.base_url, repo
                )
                return await self._get_gitlab_file_content_raw(
                    client,
                    provider.token,
                    provider.base_url,
                    project["id"],
                    file_path,
                    branch,
                )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported git provider",
        )

    async def _get_github_file_content_raw(
        self,
        client: httpx.AsyncClient,
        token: str,
        full_name: str,
        path: str,
        ref: str,
    ) -> bytes | None:
        """Get raw binary file content from GitHub."""
        headers = {
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
        }
        encoded_path = quote(path, safe="")
        url = f"{GITHUB_API_BASE}/repos/{full_name}/contents/{encoded_path}"
        response = await client.get(url, headers=headers, params={"ref": ref})
        if response.status_code == 404:
            return None
        if response.status_code in (403, 429):
            raise HTTPException(
                status_code=response.status_code,
                detail="GitHub API rate limit exceeded",
            )
        if response.status_code >= 400:
            raise HTTPException(
                status_code=response.status_code,
                detail=f"GitHub API error: {response.text[:200]}",
            )
        data = response.json()
        content = data.get("content")
        if not content:
            return None
        # Remove newlines that GitHub adds to base64 content
        content = content.replace("\n", "")
        return base64.b64decode(content)

    async def _get_gitlab_file_content_raw(
        self,
        client: httpx.AsyncClient,
        token: str,
        base_url: str | None,
        project_id: int,
        path: str,
        ref: str,
    ) -> bytes | None:
        """Get raw binary file content from GitLab."""
        api_base = base_url or "https://gitlab.com/api/v4"
        headers = {"PRIVATE-TOKEN": token}
        encoded_path = quote(path, safe="")
        url = f"{api_base}/projects/{project_id}/repository/files/{encoded_path}"
        response = await client.get(url, headers=headers, params={"ref": ref})
        if response.status_code == 404:
            return None
        if response.status_code in (403, 429):
            raise HTTPException(
                status_code=response.status_code,
                detail="GitLab API rate limit exceeded",
            )
        if response.status_code >= 400:
            raise HTTPException(
                status_code=response.status_code,
                detail=f"GitLab API error: {response.text[:200]}",
            )
        data = response.json()
        content = data.get("content")
        if not content:
            return None
        return base64.b64decode(content)

    async def list_projects_for_commit_hours(
        self, workspace_id: str
    ) -> tuple[GitProviderConfig, list[dict[str, Any]]]:
        provider = await self._resolve_provider(workspace_id)
        timeout = httpx.Timeout(30.0)
        if provider.provider == "github":
            async with httpx.AsyncClient(timeout=timeout) as client:
                repos = await self._list_github_repos_edge(client, provider.token)
                formatted = [
                    {
                        "name": repo.get("name", ""),
                        "full_name": repo.get("full_name", ""),
                        "default_branch": repo.get("default_branch") or "main",
                    }
                    for repo in repos
                ]
                return provider, formatted
        if provider.provider == "gitlab":
            async with httpx.AsyncClient(timeout=timeout) as client:
                projects = await self._list_gitlab_projects_edge(
                    client, provider.token, provider.base_url
                )
                formatted = [
                    {
                        "id": project.get("id"),
                        "name": project.get("name", ""),
                        "path_with_namespace": project.get("path_with_namespace", ""),
                        "default_branch": project.get("default_branch") or "main",
                    }
                    for project in projects
                ]
                return provider, formatted
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported git provider",
        )

    async def list_repos(self, workspace_id: str) -> list[dict[str, Any]]:
        provider = await self._resolve_provider(workspace_id)
        timeout = httpx.Timeout(30.0)
        if provider.provider == "github":
            async with httpx.AsyncClient(timeout=timeout) as client:
                repos = await self._list_github_repos(client, provider.token)
                repos_with_branches = []
                for repo in repos:
                    branches = await self._list_github_branches(
                        client, provider.token, repo["full_name"]
                    )
                    repos_with_branches.append(
                        {
                            "reponame": repo["full_name"],
                            "branches": [
                                {"branch_name": branch} for branch in branches
                            ],
                        }
                    )
                return repos_with_branches
        if provider.provider == "gitlab":
            async with httpx.AsyncClient(timeout=timeout) as client:
                projects = await self._list_gitlab_projects(
                    client, provider.token, provider.base_url
                )
                repos_with_branches = []
                for project in projects:
                    branches = await self._list_gitlab_branches(
                        client, provider.token, provider.base_url, project["id"]
                    )
                    repos_with_branches.append(
                        {
                            "reponame": project["path_with_namespace"],
                            "branches": [
                                {"branch_name": branch} for branch in branches
                            ],
                        }
                    )
                return repos_with_branches
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported git provider",
        )

    async def list_repos_edge(self, workspace_id: str) -> tuple[str, list[dict[str, Any]]]:
        provider = await self._resolve_provider(workspace_id)
        timeout = httpx.Timeout(30.0)
        if provider.provider == "github":
            async with httpx.AsyncClient(timeout=timeout) as client:
                repos = await self._list_github_repos_edge(client, provider.token)
                formatted = [
                    {
                        "name": repo.get("name", ""),
                        "full_name": repo.get("full_name", ""),
                        "description": repo.get("description"),
                        "default_branch": repo.get("default_branch") or "main",
                        "visibility": repo.get("visibility"),
                        "last_activity_at": repo.get("updated_at"),
                    }
                    for repo in repos
                ]
                return provider.provider, formatted
        if provider.provider == "gitlab":
            async with httpx.AsyncClient(timeout=timeout) as client:
                projects = await self._list_gitlab_projects_edge(
                    client, provider.token, provider.base_url
                )
                formatted = [
                    {
                        "name": project.get("name", ""),
                        "full_name": project.get("path_with_namespace", ""),
                        "description": project.get("description"),
                        "default_branch": project.get("default_branch") or "main",
                        "visibility": project.get("visibility"),
                        "last_activity_at": project.get("last_activity_at"),
                    }
                    for project in projects
                ]
                return provider.provider, formatted
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported git provider",
        )

    async def get_file_content(
        self,
        workspace_id: str,
        repo: str,
        file_path: str,
        branch: str,
    ) -> str | None:
        provider = await self._resolve_provider(workspace_id)
        timeout = httpx.Timeout(30.0)
        if provider.provider == "github":
            async with httpx.AsyncClient(timeout=timeout) as client:
                return await self._get_github_file_content(
                    client, provider.token, repo, file_path, branch
                )
        if provider.provider == "gitlab":
            async with httpx.AsyncClient(timeout=timeout) as client:
                project = await self._find_gitlab_project(
                    client, provider.token, provider.base_url, repo
                )
                return await self._get_gitlab_file_content(
                    client,
                    provider.token,
                    provider.base_url,
                    project["id"],
                    file_path,
                    branch,
                )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported git provider",
        )

    async def list_branches_edge(
        self, workspace_id: str, repo: str
    ) -> tuple[str, list[dict[str, str]]]:
        provider = await self._resolve_provider(workspace_id)
        timeout = httpx.Timeout(30.0)
        if provider.provider == "github":
            async with httpx.AsyncClient(timeout=timeout) as client:
                branches = await self._list_github_branches_detail(
                    client, provider.token, repo
                )
                return provider.provider, branches
        if provider.provider == "gitlab":
            async with httpx.AsyncClient(timeout=timeout) as client:
                project = await self._find_gitlab_project(
                    client, provider.token, provider.base_url, repo
                )
                branches = await self._list_gitlab_branches_detail(
                    client, provider.token, provider.base_url, project["id"]
                )
                return provider.provider, branches
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported git provider",
        )

    async def list_commits_edge(
        self,
        workspace_id: str,
        repo: str,
        branch: str,
        author: str | None,
        per_page: int = 20,
    ) -> tuple[str, list[dict[str, Any]]]:
        provider = await self._resolve_provider(workspace_id)
        timeout = httpx.Timeout(30.0)
        author_is_email = self._is_email(author)
        author_for_github = None if author_is_email else author
        author_for_gitlab = author
        normalized_email = self._normalize_email(author) if author_is_email else ""
        if provider.provider == "github":
            async with httpx.AsyncClient(timeout=timeout) as client:
                commits = await self._list_github_commits_edge(
                    client,
                    provider.token,
                    repo,
                    branch,
                    author_for_github,
                    per_page,
                )
                if author_is_email:
                    commits = [
                        commit
                        for commit in commits
                        if self._normalize_email(
                            ((commit.get("commit") or {}).get("author") or {}).get("email")
                        )
                        == normalized_email
                        or self._normalize_email(
                            ((commit.get("commit") or {}).get("committer") or {}).get("email")
                        )
                        == normalized_email
                    ]
                formatted = [
                    {
                        "sha": commit.get("sha", ""),
                        "message": (commit.get("commit") or {}).get("message", ""),
                        "author": (commit.get("commit") or {}).get("author", {}).get(
                            "name", ""
                        ),
                        "date": (commit.get("commit") or {}).get("author", {}).get(
                            "date", ""
                        ),
                        "url": commit.get("html_url"),
                    }
                    for commit in commits[:per_page]
                ]
                return provider.provider, formatted
        if provider.provider == "gitlab":
            async with httpx.AsyncClient(timeout=timeout) as client:
                project = await self._find_gitlab_project(
                    client, provider.token, provider.base_url, repo
                )
                commits = await self._list_gitlab_commits_edge(
                    client,
                    provider.token,
                    provider.base_url,
                    project["id"],
                    branch,
                    per_page,
                    author_for_gitlab,
                )
                if author_is_email:
                    commits = [
                        commit
                        for commit in commits
                        if self._normalize_email(commit.get("author_email"))
                        == normalized_email
                    ]
                formatted = [
                    {
                        "sha": commit.get("id", ""),
                        "message": commit.get("message", ""),
                        "author": commit.get("author_name", ""),
                        "date": commit.get("authored_date") or "",
                    }
                    for commit in commits[:per_page]
                ]
                return provider.provider, formatted
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported git provider",
        )

    async def list_commits_since_edge(
        self,
        workspace_id: str,
        repo: str,
        branch: str,
        since_iso: str,
        author: str | None = None,
    ) -> tuple[str, list[dict[str, Any]]]:
        provider = await self._resolve_provider(workspace_id)
        timeout = httpx.Timeout(30.0)
        author_is_email = self._is_email(author)
        author_for_github = None if author_is_email else author
        author_for_gitlab = author
        normalized_email = self._normalize_email(author) if author_is_email else ""
        if provider.provider == "github":
            async with httpx.AsyncClient(timeout=timeout) as client:
                commits = await self._list_github_commits_since(
                    client,
                    provider.token,
                    repo,
                    branch,
                    since_iso,
                    author_for_github,
                )
                if author_is_email:
                    commits = [
                        commit
                        for commit in commits
                        if self._normalize_email(
                            ((commit.get("commit") or {}).get("author") or {}).get("email")
                        )
                        == normalized_email
                        or self._normalize_email(
                            ((commit.get("commit") or {}).get("committer") or {}).get("email")
                        )
                        == normalized_email
                    ]
                formatted = [
                    {
                        "sha": commit.get("sha", ""),
                        "message": (commit.get("commit") or {}).get("message", ""),
                        "author": (commit.get("commit") or {}).get("author", {}).get(
                            "name", ""
                        ),
                        "date": (commit.get("commit") or {}).get("author", {}).get(
                            "date", ""
                        ),
                        "url": commit.get("html_url"),
                    }
                    for commit in commits
                ]
                return provider.provider, formatted
        if provider.provider == "gitlab":
            async with httpx.AsyncClient(timeout=timeout) as client:
                project = await self._find_gitlab_project(
                    client, provider.token, provider.base_url, repo
                )
                commits = await self._list_gitlab_commits_since(
                    client,
                    provider.token,
                    provider.base_url,
                    project["id"],
                    branch,
                    since_iso,
                    author_for_gitlab,
                )
                if author_is_email:
                    commits = [
                        commit
                        for commit in commits
                        if self._normalize_email(commit.get("author_email"))
                        == normalized_email
                    ]
                formatted = [
                    {
                        "sha": commit.get("id", ""),
                        "message": commit.get("message", ""),
                        "author": commit.get("author_name", ""),
                        "date": commit.get("authored_date") or "",
                    }
                    for commit in commits
                ]
                return provider.provider, formatted
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported git provider",
        )

    async def list_commit_files_basic(
        self,
        workspace_id: str,
        repo: str,
        commit_sha: str,
    ) -> list[dict[str, Any]]:
        provider = await self._resolve_provider(workspace_id)
        timeout = httpx.Timeout(30.0)
        if provider.provider == "github":
            async with httpx.AsyncClient(timeout=timeout) as client:
                commit_data = await self._get_github_commit(
                    client, provider.token, repo, commit_sha
                )
                files = commit_data.get("files") or []
                return [
                    {
                        "filename": file_info.get("filename") or "",
                        "status": file_info.get("status") or "modified",
                        "deleted": (file_info.get("status") or "") == "removed",
                    }
                    for file_info in files
                ]
        if provider.provider == "gitlab":
            async with httpx.AsyncClient(timeout=timeout) as client:
                project = await self._find_gitlab_project(
                    client, provider.token, provider.base_url, repo
                )
                diffs = await self._get_gitlab_commit_diffs(
                    client,
                    provider.token,
                    provider.base_url,
                    project["id"],
                    commit_sha,
                )
                items: list[dict[str, Any]] = []
                for diff_info in diffs:
                    path = diff_info.get("new_path") or diff_info.get("old_path") or ""
                    deleted = bool(diff_info.get("deleted_file"))
                    status = (
                        "removed"
                        if deleted
                        else "added"
                        if diff_info.get("new_file")
                        else "modified"
                    )
                    items.append(
                        {
                            "filename": path,
                            "status": status,
                            "deleted": deleted,
                        }
                    )
                return items
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported git provider",
        )

    async def get_commit_files_edge(
        self,
        workspace_id: str,
        repo: str,
        commit_sha: str,
        branch: str | None,
        trusted_extensions: list[dict[str, Any]],
    ) -> dict[str, Any]:
        provider = await self._resolve_provider(workspace_id)
        extension_limits = {
            item["extension_name"].lower(): item["file_limit"]
            for item in trusted_extensions
        }
        timeout = httpx.Timeout(30.0)
        if provider.provider == "github":
            async with httpx.AsyncClient(timeout=timeout) as client:
                commit_data = await self._get_github_commit(
                    client, provider.token, repo, commit_sha
                )
                files = await self._build_github_commit_files(
                    client,
                    provider.token,
                    repo,
                    commit_sha,
                    commit_data.get("files") or [],
                    extension_limits,
                )
                commit_info = self._format_github_commit_edge(commit_data)
                build_script = await self._get_github_file_content(
                    client,
                    provider.token,
                    repo,
                    "build_and_run.sh",
                    branch or "main",
                )
                return {
                    "files": files,
                    "commit": {
                        **commit_info,
                        "branch": branch or "unknown",
                    },
                    "buildScript": build_script,
                    "provider": provider.provider,
                }
        if provider.provider == "gitlab":
            async with httpx.AsyncClient(timeout=timeout) as client:
                project = await self._find_gitlab_project(
                    client, provider.token, provider.base_url, repo
                )
                commit_data = await self._get_gitlab_commit(
                    client,
                    provider.token,
                    provider.base_url,
                    project["id"],
                    commit_sha,
                )
                diffs = await self._get_gitlab_commit_diffs(
                    client,
                    provider.token,
                    provider.base_url,
                    project["id"],
                    commit_sha,
                )
                files = await self._build_gitlab_commit_files(
                    client,
                    provider.token,
                    provider.base_url,
                    project["id"],
                    commit_sha,
                    diffs,
                    extension_limits,
                )
                commit_info = self._format_gitlab_commit_edge(commit_data)
                build_script = await self._get_gitlab_file_content(
                    client,
                    provider.token,
                    provider.base_url,
                    project["id"],
                    "build_and_run.sh",
                    branch or "main",
                )
                return {
                    "files": files,
                    "commit": {
                        **commit_info,
                        "branch": branch or "unknown",
                    },
                    "buildScript": build_script,
                    "provider": provider.provider,
                }
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported git provider",
        )

    async def get_commit_files_full(
        self,
        workspace_id: str,
        repo: str,
        commit_sha: str,
        branch: str | None = None,
    ) -> dict[str, Any]:
        provider = await self._resolve_provider(workspace_id)
        timeout = httpx.Timeout(30.0)
        if provider.provider == "github":
            async with httpx.AsyncClient(timeout=timeout) as client:
                commit_data = await self._get_github_commit(
                    client, provider.token, repo, commit_sha
                )
                files = await self._build_github_commit_files(
                    client,
                    provider.token,
                    repo,
                    commit_sha,
                    commit_data.get("files") or [],
                    None,
                )
                commit_info = self._format_github_commit_edge(commit_data)
                return {
                    "files": files,
                    "commit": {
                        **commit_info,
                        "branch": branch or "unknown",
                    },
                    "provider": provider.provider,
                }
        if provider.provider == "gitlab":
            async with httpx.AsyncClient(timeout=timeout) as client:
                project = await self._find_gitlab_project(
                    client, provider.token, provider.base_url, repo
                )
                commit_data = await self._get_gitlab_commit(
                    client,
                    provider.token,
                    provider.base_url,
                    project["id"],
                    commit_sha,
                )
                diffs = await self._get_gitlab_commit_diffs(
                    client,
                    provider.token,
                    provider.base_url,
                    project["id"],
                    commit_sha,
                )
                files = await self._build_gitlab_commit_files(
                    client,
                    provider.token,
                    provider.base_url,
                    project["id"],
                    commit_sha,
                    diffs,
                    None,
                )
                commit_info = self._format_gitlab_commit_edge(commit_data)
                return {
                    "files": files,
                    "commit": {
                        **commit_info,
                        "branch": branch or "unknown",
                    },
                    "provider": provider.provider,
                }
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported git provider",
        )

    async def list_commits(
        self,
        workspace_id: str,
        repo_name: str,
        branch_name: str,
        username: str,
    ) -> list[dict[str, str]]:
        provider = await self._resolve_provider(workspace_id)
        timeout = httpx.Timeout(30.0)
        if provider.provider == "github":
            async with httpx.AsyncClient(timeout=timeout) as client:
                repo = await self._find_github_repo(client, provider.token, repo_name)
                branches = await self._list_github_branches(
                    client, provider.token, repo["full_name"]
                )
                if branch_name not in branches:
                    raise HTTPException(
                        status_code=status.HTTP_404_NOT_FOUND,
                        detail="Branch not found",
                    )
                commits = await self._list_github_commits(
                    client,
                    provider.token,
                    repo["full_name"],
                    branch_name,
                    username,
                )
                return [self._format_github_commit(commit) for commit in commits]
        if provider.provider == "gitlab":
            async with httpx.AsyncClient(timeout=timeout) as client:
                project = await self._find_gitlab_project(
                    client, provider.token, provider.base_url, repo_name
                )
                branches = await self._list_gitlab_branches(
                    client, provider.token, provider.base_url, project["id"]
                )
                if branch_name not in branches:
                    raise HTTPException(
                        status_code=status.HTTP_404_NOT_FOUND,
                        detail="Branch not found",
                    )
                commits = await self._list_gitlab_commits(
                    client,
                    provider.token,
                    provider.base_url,
                    project["id"],
                    branch_name,
                    username,
                )
                return [self._format_gitlab_commit(commit) for commit in commits]
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported git provider",
        )

    async def get_commit_files(
        self,
        workspace_id: str,
        commit_id: str,
        trusted_extensions: list[dict[str, Any]],
    ) -> str:
        provider = await self._resolve_provider(workspace_id)
        extension_limits = {
            item["extension_name"].lower(): item["file_limit"]
            for item in trusted_extensions
        }
        timeout = httpx.Timeout(30.0)
        if provider.provider == "github":
            async with httpx.AsyncClient(timeout=timeout) as client:
                repo, commit_data = await self._find_github_commit(
                    client, provider.token, commit_id
                )
                files = commit_data.get("files") or []
                return await self._build_github_commit_info(
                    client,
                    provider.token,
                    repo["full_name"],
                    commit_id,
                    files,
                    extension_limits,
                )
        if provider.provider == "gitlab":
            async with httpx.AsyncClient(timeout=timeout) as client:
                project = await self._find_gitlab_commit(
                    client, provider.token, provider.base_url, commit_id
                )
                diffs = await self._get_gitlab_commit_diffs(
                    client, provider.token, provider.base_url, project["id"], commit_id
                )
                return await self._build_gitlab_commit_info(
                    client,
                    provider.token,
                    provider.base_url,
                    project["id"],
                    commit_id,
                    diffs,
                    extension_limits,
                )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported git provider",
        )

    async def get_commit_meta(
        self,
        workspace_id: str,
        repo: str | None,
        commit_id: str,
    ) -> dict[str, Any]:
        provider = await self._resolve_provider(workspace_id)
        timeout = httpx.Timeout(30.0)
        if provider.provider == "github":
            async with httpx.AsyncClient(timeout=timeout) as client:
                if repo:
                    repo_info = await self._find_github_repo(client, provider.token, repo)
                    commit_data = await self._get_github_commit(
                        client, provider.token, repo_info["full_name"], commit_id
                    )
                else:
                    _, commit_data = await self._find_github_commit(
                        client, provider.token, commit_id
                    )
                return self._format_github_commit_meta(commit_data)
        if provider.provider == "gitlab":
            async with httpx.AsyncClient(timeout=timeout) as client:
                if repo:
                    project = await self._find_gitlab_project(
                        client, provider.token, provider.base_url, repo
                    )
                else:
                    project = await self._find_gitlab_commit(
                        client, provider.token, provider.base_url, commit_id
                    )
                commit_data = await self._get_gitlab_commit(
                    client, provider.token, provider.base_url, project["id"], commit_id
                )
                diffs = await self._get_gitlab_commit_diffs(
                    client, provider.token, provider.base_url, project["id"], commit_id
                )
                return self._format_gitlab_commit_meta(commit_data, len(diffs))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported git provider",
        )

    async def _resolve_provider(self, workspace_id: str) -> GitProviderConfig:
        gitlab_token = await self._get_secret(workspace_id, "GITLAB_TOKEN")
        if not gitlab_token:
            gitlab_token = await self._get_secret(workspace_id, "GITLAB_KEY")
        if gitlab_token:
            gitlab_url = await self._get_secret(workspace_id, "GITLAB_URL")
            if not gitlab_url:
                gitlab_url = settings.gitlab_base_url
            if not gitlab_url:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="GitLab URL not found",
                )
            base_url = gitlab_url.rstrip("/") + "/api/v4"
            return GitProviderConfig("gitlab", gitlab_token, base_url)
        github_token = await self._get_secret(workspace_id, "GITHUB_TOKEN")
        if not github_token:
            github_token = await self._get_secret(workspace_id, "GITHUB_KEY")
        if github_token:
            return GitProviderConfig("github", github_token)
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Git provider secrets not found",
        )

    async def _get_secret(self, workspace_id: str, secret_key: str) -> str | None:
        result = await self.db.execute(
            select(WorkspaceSecret).where(
                WorkspaceSecret.workspace_id == workspace_id,
                WorkspaceSecret.secret_key == secret_key,
            )
        )
        secret = result.scalars().first()
        return secret.secret_value if secret else None

    async def _list_github_repos(
        self, client: httpx.AsyncClient, token: str
    ) -> list[dict[str, Any]]:
        headers = {"Authorization": f"Bearer {token}"}
        repos = await self._github_paginate(
            client,
            f"{GITHUB_API_BASE}/user/repos",
            headers,
            params={"per_page": 100, "type": "all", "sort": "full_name"},
        )
        orgs = await self._github_paginate(
            client,
            f"{GITHUB_API_BASE}/user/orgs",
            headers,
            params={"per_page": 100},
        )
        org_repos: list[dict[str, Any]] = []
        for org in orgs:
            login = org.get("login")
            if not login:
                continue
            org_repos.extend(
                await self._github_paginate(
                    client,
                    f"{GITHUB_API_BASE}/orgs/{login}/repos",
                    headers,
                    params={"per_page": 100, "type": "all"},
                )
            )
        merged: dict[str, dict[str, Any]] = {
            repo["full_name"]: repo for repo in repos + org_repos if repo.get("full_name")
        }
        return list(merged.values())

    async def _list_github_repos_edge(
        self, client: httpx.AsyncClient, token: str
    ) -> list[dict[str, Any]]:
        headers = {"Authorization": f"Bearer {token}"}
        return await self._github_paginate(
            client,
            f"{GITHUB_API_BASE}/user/repos",
            headers,
            params={"per_page": 100, "sort": "updated"},
        )

    async def _list_github_branches(
        self, client: httpx.AsyncClient, token: str, full_name: str
    ) -> list[str]:
        headers = {"Authorization": f"Bearer {token}"}
        branches = await self._github_paginate(
            client,
            f"{GITHUB_API_BASE}/repos/{full_name}/branches",
            headers,
            params={"per_page": 100},
        )
        return [branch.get("name") for branch in branches if branch.get("name")]

    async def _list_github_branches_detail(
        self, client: httpx.AsyncClient, token: str, full_name: str
    ) -> list[dict[str, str]]:
        headers = {"Authorization": f"Bearer {token}"}
        branches = await self._github_paginate(
            client,
            f"{GITHUB_API_BASE}/repos/{full_name}/branches",
            headers,
            params={"per_page": 100},
        )
        formatted: list[dict[str, str]] = []
        for branch in branches:
            name = branch.get("name")
            if not name:
                continue
            sha = (branch.get("commit") or {}).get("sha") or ""
            formatted.append({"name": name, "sha": sha})
        return formatted

    async def _list_github_commits(
        self,
        client: httpx.AsyncClient,
        token: str,
        full_name: str,
        branch_name: str,
        username: str,
    ) -> list[dict[str, Any]]:
        headers = {"Authorization": f"Bearer {token}"}
        return await self._github_paginate(
            client,
            f"{GITHUB_API_BASE}/repos/{full_name}/commits",
            headers,
            params={
                "per_page": 100,
                "sha": branch_name,
                "author": username,
            },
        )

    async def _list_github_commits_edge(
        self,
        client: httpx.AsyncClient,
        token: str,
        full_name: str,
        branch_name: str,
        author: str | None,
        per_page: int,
    ) -> list[dict[str, Any]]:
        headers = {"Authorization": f"Bearer {token}"}
        params: dict[str, Any] = {
            "per_page": per_page,
            "sha": branch_name,
        }
        if author:
            params["author"] = author
        response = await client.get(
            f"{GITHUB_API_BASE}/repos/{full_name}/commits",
            headers=headers,
            params=params,
        )
        if response.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"GitHub error: {response.text}",
            )
        data = response.json()
        return data if isinstance(data, list) else []

    async def _list_github_commits_since(
        self,
        client: httpx.AsyncClient,
        token: str,
        full_name: str,
        branch_name: str,
        since_iso: str,
        author: str | None = None,
    ) -> list[dict[str, Any]]:
        headers = {"Authorization": f"Bearer {token}"}
        params: dict[str, Any] = {
            "per_page": 100,
            "sha": branch_name,
            "since": since_iso,
        }
        if author:
            params["author"] = author
        return await self._github_paginate(
            client,
            f"{GITHUB_API_BASE}/repos/{full_name}/commits",
            headers,
            params=params,
        )

    async def _find_github_repo(
        self, client: httpx.AsyncClient, token: str, repo_name: str
    ) -> dict[str, Any]:
        self._last_fuzzy_match = None  # Reset fuzzy match message
        repos = await self._list_github_repos(client, token)
        repo_name_lower = repo_name.lower()
        
        # 1. Exact match with full_name or name
        matches = [
            repo
            for repo in repos
            if repo_name_lower in {repo.get("name", "").lower(), repo.get("full_name", "").lower()}
        ]
        if len(matches) == 1:
            return matches[0]
        if len(matches) > 1:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Repository name is ambiguous",
            )
        
        # 2. Fuzzy matching - find most similar repository
        best_match = None
        best_score = 0.0
        
        for repo in repos:
            name = repo.get("name", "")
            full_name = repo.get("full_name", "")
            score = max(
                _similarity_ratio(repo_name, name),
                _similarity_ratio(repo_name, full_name)
            )
            if score > best_score:
                best_score = score
                best_match = repo
        
        if best_match and best_score >= self.SIMILARITY_THRESHOLD:
            matched_name = best_match.get("full_name", best_match.get("name", ""))
            self._last_fuzzy_match = f"⚠️ Репозиторий '{repo_name}' не найден, использован похожий: '{matched_name}'"
            return best_match
        
        # 3. No match found
        available = [r.get("full_name", r.get("name", "")) for r in repos[:5]]
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Репозиторий '{repo_name}' не найден. Доступные: {', '.join(available)}... Используй list_repos.",
        )

    async def _find_github_commit(
        self, client: httpx.AsyncClient, token: str, commit_id: str
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        repos = await self._list_github_repos(client, token)
        headers = {"Authorization": f"Bearer {token}"}
        for repo in repos:
            full_name = repo.get("full_name")
            if not full_name:
                continue
            url = f"{GITHUB_API_BASE}/repos/{full_name}/commits/{commit_id}"
            response = await client.get(url, headers=headers)
            if response.status_code == 404:
                continue
            if response.status_code >= 400:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail=f"GitHub error: {response.text}",
                )
            return repo, response.json()
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Commit not found",
        )

    async def _get_github_commit(
        self,
        client: httpx.AsyncClient,
        token: str,
        full_name: str,
        commit_id: str,
    ) -> dict[str, Any]:
        headers = {"Authorization": f"Bearer {token}"}
        url = f"{GITHUB_API_BASE}/repos/{full_name}/commits/{commit_id}"
        response = await client.get(url, headers=headers)
        if response.status_code == 404:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Commit not found",
            )
        if response.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"GitHub error: {response.text}",
            )
        return response.json()

    async def _get_github_file_content(
        self,
        client: httpx.AsyncClient,
        token: str,
        full_name: str,
        path: str,
        commit_id: str,
    ) -> str | None:
        headers = {"Authorization": f"Bearer {token}"}
        url = f"{GITHUB_API_BASE}/repos/{full_name}/contents/{quote(path)}"
        response = await client.get(url, headers=headers, params={"ref": commit_id})
        if response.status_code == 404:
            return None
        if response.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"GitHub error: {response.text}",
            )
        data = response.json()
        content = data.get("content")
        if not content:
            return None
        encoding = data.get("encoding", "base64")
        if encoding != "base64":
            return None
        return self._decode_base64_text_content(content)

    async def _list_gitlab_projects(
        self,
        client: httpx.AsyncClient,
        token: str,
        base_url: str,
    ) -> list[dict[str, Any]]:
        headers = {"PRIVATE-TOKEN": token}
        return await self._gitlab_paginate(
            client,
            f"{base_url}/projects",
            headers,
            params={"min_access_level": 10, "per_page": 100},
        )

    async def _list_gitlab_projects_edge(
        self,
        client: httpx.AsyncClient,
        token: str,
        base_url: str,
    ) -> list[dict[str, Any]]:
        headers = {"PRIVATE-TOKEN": token}
        return await self._gitlab_paginate(
            client,
            f"{base_url}/projects",
            headers,
            params={
                "min_access_level": 10,
                "per_page": 100,
                "order_by": "last_activity_at",
            },
        )

    async def _list_gitlab_branches(
        self,
        client: httpx.AsyncClient,
        token: str,
        base_url: str,
        project_id: int,
    ) -> list[str]:
        headers = {"PRIVATE-TOKEN": token}
        branches = await self._gitlab_paginate(
            client,
            f"{base_url}/projects/{project_id}/repository/branches",
            headers,
            params={"per_page": 100},
        )
        return [branch.get("name") for branch in branches if branch.get("name")]

    async def _list_gitlab_branches_detail(
        self,
        client: httpx.AsyncClient,
        token: str,
        base_url: str,
        project_id: int,
    ) -> list[dict[str, str]]:
        headers = {"PRIVATE-TOKEN": token}
        branches = await self._gitlab_paginate(
            client,
            f"{base_url}/projects/{project_id}/repository/branches",
            headers,
            params={"per_page": 100},
        )
        formatted: list[dict[str, str]] = []
        for branch in branches:
            name = branch.get("name")
            if not name:
                continue
            sha = (branch.get("commit") or {}).get("id") or ""
            formatted.append({"name": name, "sha": sha})
        return formatted

    async def _list_gitlab_commits(
        self,
        client: httpx.AsyncClient,
        token: str,
        base_url: str,
        project_id: int,
        branch_name: str,
        username: str,
    ) -> list[dict[str, Any]]:
        headers = {"PRIVATE-TOKEN": token}
        return await self._gitlab_paginate(
            client,
            f"{base_url}/projects/{project_id}/repository/commits",
            headers,
            params={
                "per_page": 100,
                "ref_name": branch_name,
                "author_username": username.lstrip("@"),
            },
        )

    async def _list_gitlab_commits_since(
        self,
        client: httpx.AsyncClient,
        token: str,
        base_url: str,
        project_id: int,
        branch_name: str,
        since_iso: str,
        author: str | None = None,
    ) -> list[dict[str, Any]]:
        headers = {"PRIVATE-TOKEN": token}
        params: dict[str, Any] = {
            "per_page": 100,
            "ref_name": branch_name,
            "since": since_iso,
        }
        if author:
            if "@" in author:
                params["author_email"] = author
            else:
                params["author_username"] = author.lstrip("@")
        return await self._gitlab_paginate(
            client,
            f"{base_url}/projects/{project_id}/repository/commits",
            headers,
            params=params,
        )

    async def _list_gitlab_commits_edge(
        self,
        client: httpx.AsyncClient,
        token: str,
        base_url: str,
        project_id: int,
        branch_name: str,
        per_page: int,
        author: str | None = None,
    ) -> list[dict[str, Any]]:
        headers = {"PRIVATE-TOKEN": token}
        params: dict[str, Any] = {
            "per_page": per_page,
            "ref_name": branch_name,
        }
        if author:
            if "@" in author:
                params["author_email"] = author
            else:
                # GitLab expects username without @ prefix
                params["author_username"] = author.lstrip("@")
        response = await client.get(
            f"{base_url}/projects/{project_id}/repository/commits",
            headers=headers,
            params=params,
        )
        if response.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"GitLab error: {response.text}",
            )
        data = response.json()
        return data if isinstance(data, list) else []

    async def _find_gitlab_project(
        self,
        client: httpx.AsyncClient,
        token: str,
        base_url: str,
        repo_name: str,
    ) -> dict[str, Any]:
        import logging
        logger = logging.getLogger(__name__)
        
        self._last_fuzzy_match = None  # Reset fuzzy match message
        
        # 1. Try direct project lookup by path (faster)
        encoded_path = quote(repo_name, safe="")
        direct_url = f"{base_url}/projects/{encoded_path}"
        headers = {"PRIVATE-TOKEN": token}
        try:
            response = await client.get(direct_url, headers=headers)
            if response.status_code == 200:
                logger.info(f"Found GitLab project directly: {repo_name}")
                return response.json()
        except Exception as e:
            logger.warning(f"Direct GitLab project lookup failed for '{repo_name}': {e}")
        
        # 2. Fallback to listing all projects
        projects = await self._list_gitlab_projects(client, token, base_url)
        logger.info(f"Searching for '{repo_name}' in {len(projects)} projects")
        repo_name_lower = repo_name.lower()
        
        # 2a. Exact match with full path (path_with_namespace)
        exact_full = [
            p for p in projects
            if p.get("path_with_namespace", "").lower() == repo_name_lower
        ]
        if len(exact_full) == 1:
            return exact_full[0]
        
        # 2b. Exact match with short name (path)
        exact_short = [
            p for p in projects
            if p.get("path", "").lower() == repo_name_lower
        ]
        if len(exact_short) == 1:
            return exact_short[0]
        
        # 2c. Partial match (repo_name contained in path_with_namespace or path)
        partial = [
            p for p in projects
            if repo_name_lower in p.get("path_with_namespace", "").lower()
               or repo_name_lower in p.get("path", "").lower()
        ]
        if len(partial) == 1:
            return partial[0]
        
        if len(partial) > 1:
            names = [p.get("path_with_namespace") for p in partial[:5]]
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Неоднозначное имя репозитория '{repo_name}'. Используй полное имя из list_repos: {', '.join(names)}",
            )
        
        # 3. Fuzzy matching - find most similar repository
        best_match = None
        best_score = 0.0
        
        for p in projects:
            path = p.get("path_with_namespace", "")
            short_name = p.get("path", "")
            score = max(
                _similarity_ratio(repo_name, path),
                _similarity_ratio(repo_name, short_name)
            )
            if score > best_score:
                best_score = score
                best_match = p
        
        if best_match and best_score >= self.SIMILARITY_THRESHOLD:
            matched_name = best_match.get("path_with_namespace", "")
            self._last_fuzzy_match = f"⚠️ Репозиторий '{repo_name}' не найден, использован похожий: '{matched_name}'"
            logger.info(f"Fuzzy match: '{repo_name}' -> '{matched_name}' (score: {best_score:.2f})")
            return best_match
        
        # 4. No match found
        available_names = [p.get("path_with_namespace", "") for p in projects[:5]]
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Репозиторий '{repo_name}' не найден среди {len(projects)} доступных проектов. Доступные: {', '.join(available_names)}... Используй list_repos для получения списка.",
        )

    async def _find_gitlab_commit(
        self,
        client: httpx.AsyncClient,
        token: str,
        base_url: str,
        commit_id: str,
    ) -> dict[str, Any]:
        projects = await self._list_gitlab_projects(client, token, base_url)
        headers = {"PRIVATE-TOKEN": token}
        for project in projects:
            project_id = project.get("id")
            if not project_id:
                continue
            url = f"{base_url}/projects/{project_id}/repository/commits/{commit_id}"
            response = await client.get(url, headers=headers)
            if response.status_code == 404:
                continue
            if response.status_code >= 400:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail=f"GitLab error: {response.text}",
                )
            return project
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Commit not found",
        )

    async def _get_gitlab_commit(
        self,
        client: httpx.AsyncClient,
        token: str,
        base_url: str,
        project_id: int,
        commit_id: str,
    ) -> dict[str, Any]:
        headers = {"PRIVATE-TOKEN": token}
        url = f"{base_url}/projects/{project_id}/repository/commits/{commit_id}"
        response = await client.get(url, headers=headers)
        if response.status_code == 404:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Commit not found",
            )
        if response.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"GitLab error: {response.text}",
            )
        return response.json()

    async def _get_gitlab_commit_diffs(
        self,
        client: httpx.AsyncClient,
        token: str,
        base_url: str,
        project_id: int,
        commit_id: str,
    ) -> list[dict[str, Any]]:
        headers = {"PRIVATE-TOKEN": token}
        response = await client.get(
            f"{base_url}/projects/{project_id}/repository/commits/{commit_id}/diff",
            headers=headers,
        )
        if response.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"GitLab error: {response.text}",
            )
        return response.json()

    async def _get_gitlab_file_content(
        self,
        client: httpx.AsyncClient,
        token: str,
        base_url: str,
        project_id: int,
        path: str,
        commit_id: str,
    ) -> str | None:
        headers = {"PRIVATE-TOKEN": token}
        encoded_path = quote(path, safe="")
        url = f"{base_url}/projects/{project_id}/repository/files/{encoded_path}"
        response = await client.get(url, headers=headers, params={"ref": commit_id})
        if response.status_code == 404:
            return None
        if response.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"GitLab error: {response.text}",
            )
        data = response.json()
        content = data.get("content")
        if not content:
            return None
        return self._decode_base64_text_content(content)

    async def _github_paginate(
        self,
        client: httpx.AsyncClient,
        url: str,
        headers: dict[str, str],
        params: dict[str, Any] | None = None,
    ) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        next_url = url
        next_params = params
        while next_url:
            response = await client.get(next_url, headers=headers, params=next_params)
            if response.status_code >= 400:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail=f"GitHub error: {response.text}",
                )
            data = response.json()
            if isinstance(data, list):
                items.extend(data)
            link_header = response.headers.get("Link")
            next_url = self._parse_github_next_link(link_header)
            next_params = None
        return items

    @staticmethod
    def _parse_github_next_link(link_header: str | None) -> str | None:
        if not link_header:
            return None
        for part in link_header.split(","):
            if 'rel="next"' in part:
                start = part.find("<")
                end = part.find(">")
                if start != -1 and end != -1:
                    return part[start + 1 : end]
        return None

    async def setup_webhooks(
        self,
        workspace_id: str,
        webhook_url: str,
    ) -> list[dict[str, Any]]:
        """Auto-register push webhooks on all repos for a workspace.

        Uses the existing GITLAB_TOKEN / GITHUB_TOKEN and creates a
        webhook secret in workspace_secrets if one doesn't exist yet.

        Returns a list of results per repo (created / already_exists / error).
        """
        import secrets as _secrets

        provider = await self._resolve_provider(workspace_id)
        timeout = httpx.Timeout(30.0)
        results: list[dict[str, Any]] = []

        if provider.provider == "gitlab":
            secret_key = "GITLAB_WEBHOOK_SECRET"
            secret = await self._get_secret(workspace_id, secret_key)
            if not secret:
                secret = _secrets.token_hex(32)
                await self._set_secret(workspace_id, secret_key, secret)

            async with httpx.AsyncClient(timeout=timeout) as client:
                projects = await self._list_gitlab_projects_edge(
                    client, provider.token, provider.base_url or ""
                )
                for project in projects:
                    project_id = project.get("id")
                    project_name = project.get("name") or str(project_id)
                    if not project_id:
                        continue
                    result = await self._setup_gitlab_webhook(
                        client,
                        provider.token,
                        provider.base_url or "",
                        project_id,
                        project_name,
                        webhook_url,
                        secret,
                    )
                    results.append(result)

        elif provider.provider == "github":
            secret_key = "GITHUB_WEBHOOK_SECRET"
            secret = await self._get_secret(workspace_id, secret_key)
            if not secret:
                secret = _secrets.token_hex(32)
                await self._set_secret(workspace_id, secret_key, secret)

            async with httpx.AsyncClient(timeout=timeout) as client:
                repos = await self._list_github_repos_edge(client, provider.token)
                for repo in repos:
                    full_name = repo.get("full_name") or ""
                    if not full_name:
                        continue
                    result = await self._setup_github_webhook(
                        client,
                        provider.token,
                        full_name,
                        webhook_url,
                        secret,
                    )
                    results.append(result)
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Unsupported git provider",
            )

        return results

    async def _setup_gitlab_webhook(
        self,
        client: httpx.AsyncClient,
        token: str,
        base_url: str,
        project_id: int,
        project_name: str,
        webhook_url: str,
        secret: str,
    ) -> dict[str, Any]:
        headers = {"PRIVATE-TOKEN": token, "Content-Type": "application/json"}
        # Check if webhook already exists
        resp = await client.get(
            f"{base_url}/projects/{project_id}/hooks",
            headers=headers,
        )
        if resp.status_code < 400:
            for hook in resp.json():
                if hook.get("url") == webhook_url:
                    return {
                        "repo": project_name,
                        "status": "already_exists",
                        "hook_id": hook.get("id"),
                    }
        # Create webhook
        resp = await client.post(
            f"{base_url}/projects/{project_id}/hooks",
            headers=headers,
            json={
                "url": webhook_url,
                "token": secret,
                "push_events": True,
                "merge_requests_events": False,
                "tag_push_events": False,
            },
        )
        if resp.status_code >= 400:
            return {
                "repo": project_name,
                "status": "error",
                "error": resp.text[:200],
            }
        data = resp.json()
        return {
            "repo": project_name,
            "status": "created",
            "hook_id": data.get("id"),
        }

    async def _setup_github_webhook(
        self,
        client: httpx.AsyncClient,
        token: str,
        full_name: str,
        webhook_url: str,
        secret: str,
    ) -> dict[str, Any]:
        headers = {
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github.v3+json",
        }
        # Check if webhook already exists
        resp = await client.get(
            f"{GITHUB_API_BASE}/repos/{full_name}/hooks",
            headers=headers,
        )
        if resp.status_code < 400:
            for hook in resp.json():
                config = hook.get("config") or {}
                if config.get("url") == webhook_url:
                    return {
                        "repo": full_name,
                        "status": "already_exists",
                        "hook_id": hook.get("id"),
                    }
        # Create webhook
        resp = await client.post(
            f"{GITHUB_API_BASE}/repos/{full_name}/hooks",
            headers=headers,
            json={
                "name": "web",
                "active": True,
                "events": ["push"],
                "config": {
                    "url": webhook_url,
                    "secret": secret,
                    "content_type": "json",
                },
            },
        )
        if resp.status_code >= 400:
            return {
                "repo": full_name,
                "status": "error",
                "error": resp.text[:200],
            }
        data = resp.json()
        return {
            "repo": full_name,
            "status": "created",
            "hook_id": data.get("id"),
        }

    async def _set_secret(
        self, workspace_id: str, secret_key: str, secret_value: str
    ) -> None:
        """Create or update a workspace secret."""
        import uuid as _uuid
        from app.db.models.workspace_secret import WorkspaceSecret as WS

        result = await self.db.execute(
            select(WS).where(
                WS.workspace_id == workspace_id,
                WS.secret_key == secret_key,
            )
        )
        existing = result.scalars().first()
        if existing:
            existing.secret_value = secret_value
        else:
            self.db.add(
                WS(
                    id=_uuid.uuid4(),
                    workspace_id=_uuid.UUID(workspace_id),
                    secret_key=secret_key,
                    secret_value=secret_value,
                )
            )
        await self.db.commit()

    async def _gitlab_paginate(
        self,
        client: httpx.AsyncClient,
        url: str,
        headers: dict[str, str],
        params: dict[str, Any] | None = None,
        *,
        not_found_detail: str | None = None,
        rate_limit_detail: str | None = None,
    ) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        next_page: str | None = "1"
        while next_page:
            page_params = {**(params or {}), "page": next_page, "per_page": 100}
            response = await client.get(url, headers=headers, params=page_params)
            if response.status_code == 404 and not_found_detail:
                raise HTTPException(
                    status_code=404,
                    detail=not_found_detail,
                )
            if response.status_code in (403, 429) and rate_limit_detail:
                raise HTTPException(
                    status_code=response.status_code,
                    detail=rate_limit_detail,
                )
            if response.status_code >= 400:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail=f"GitLab error: {response.text}",
                )
            data = response.json()
            if isinstance(data, list):
                items.extend(data)
            next_page = response.headers.get("X-Next-Page")
        return items

    @staticmethod
    def _format_github_commit(commit: dict[str, Any]) -> dict[str, str]:
        commit_data = commit.get("commit", {})
        author = commit_data.get("author", {})
        return {
            "id": commit.get("sha", ""),
            "message": commit_data.get("message", ""),
            "author_name": author.get("name", ""),
            "authored_date": GitProviderService._format_date(author.get("date")),
            "web_url": commit.get("html_url", ""),
        }

    @staticmethod
    def _format_gitlab_commit(commit: dict[str, Any]) -> dict[str, str]:
        date_value = commit.get("authored_date") or commit.get("created_at")
        return {
            "id": commit.get("id", ""),
            "message": commit.get("message") or commit.get("title", ""),
            "author_name": commit.get("author_name", ""),
            "authored_date": GitProviderService._format_date(date_value),
            "web_url": commit.get("web_url", ""),
        }

    @staticmethod
    def _format_github_commit_meta(commit: dict[str, Any]) -> dict[str, Any]:
        commit_data = commit.get("commit", {})
        author = commit_data.get("author", {})
        files_changed = commit.get("files") or []
        return {
            "message": commit_data.get("message", ""),
            "author": author.get("name", ""),
            "date": author.get("date", ""),
            "filesChanged": len(files_changed),
        }

    @staticmethod
    def _format_gitlab_commit_meta(
        commit: dict[str, Any], files_changed: int
    ) -> dict[str, Any]:
        return {
            "message": commit.get("message") or commit.get("title", ""),
            "author": commit.get("author_name", ""),
            "date": commit.get("authored_date") or commit.get("created_at") or "",
            "filesChanged": files_changed,
        }

    @staticmethod
    def _format_date(date_value: str | None) -> str:
        if not date_value:
            return ""
        try:
            parsed = datetime.fromisoformat(date_value.replace("Z", "+00:00"))
        except ValueError:
            return date_value
        return parsed.strftime("%d.%m.%Y")

    @staticmethod
    def _format_github_commit_edge(commit: dict[str, Any]) -> dict[str, str]:
        commit_data = commit.get("commit", {})
        author = commit_data.get("author", {})
        return {
            "sha": commit.get("sha", ""),
            "message": commit_data.get("message", ""),
            "author": author.get("name", ""),
            "date": author.get("date", ""),
            "url": commit.get("html_url", ""),
        }

    @staticmethod
    def _format_gitlab_commit_edge(commit: dict[str, Any]) -> dict[str, str]:
        date_value = commit.get("authored_date") or commit.get("created_at") or ""
        return {
            "sha": commit.get("id", ""),
            "message": commit.get("message") or commit.get("title", ""),
            "author": commit.get("author_name", ""),
            "date": date_value,
            "url": commit.get("web_url", ""),
        }

    async def _build_github_commit_info(
        self,
        client: httpx.AsyncClient,
        token: str,
        full_name: str,
        commit_id: str,
        files: list[dict[str, Any]],
        extension_limits: dict[str, int],
    ) -> str:
        full_content_entries: list[str] = []
        diff_entries: list[str] = []
        for file_info in files:
            path = file_info.get("filename", "")
            diff_text = file_info.get("patch") or ""
            additions, deletions = self._count_diff_changes(diff_text)
            header = f"File: {path}\nChanges: +{additions} -{deletions}\n"
            extension = os.path.splitext(path)[1].lower()
            content = None
            if extension in extension_limits:
                content = await self._get_github_file_content(
                    client, token, full_name, path, commit_id
                )
            if content is not None and len(content) <= extension_limits.get(
                extension, 0
            ):
                full_content_entries.append(f"{header}{content}")
            else:
                diff_entries.append(f"{header}{diff_text}")
        return self._format_commit_info(full_content_entries, diff_entries)

    async def _build_github_commit_files(
        self,
        client: httpx.AsyncClient,
        token: str,
        full_name: str,
        commit_id: str,
        files: list[dict[str, Any]],
        extension_limits: dict[str, int] | None,
    ) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        for file_info in files:
            path = file_info.get("filename", "")
            status = file_info.get("status", "")
            additions = file_info.get("additions") or 0
            deletions = file_info.get("deletions") or 0
            patch = file_info.get("patch")
            content = None
            extension = os.path.splitext(path)[1].lower()
            if status != "removed" and (
                extension_limits is None or extension in extension_limits
            ):
                content = await self._get_github_file_content(
                    client, token, full_name, path, commit_id
                )
                if content is not None and extension_limits is not None:
                    if len(content) > extension_limits.get(extension, 0):
                        content = None
            items.append(
                {
                    "filename": path,
                    "status": status or "modified",
                    "content": content,
                    "additions": additions,
                    "deletions": deletions,
                    "patch": patch,
                }
            )
        return items

    async def _build_gitlab_commit_info(
        self,
        client: httpx.AsyncClient,
        token: str,
        base_url: str,
        project_id: int,
        commit_id: str,
        diffs: list[dict[str, Any]],
        extension_limits: dict[str, int],
    ) -> str:
        full_content_entries: list[str] = []
        diff_entries: list[str] = []
        for diff_info in diffs:
            path = diff_info.get("new_path") or diff_info.get("old_path") or ""
            diff_text = diff_info.get("diff") or ""
            additions, deletions = self._count_diff_changes(diff_text)
            header = f"File: {path}\nChanges: +{additions} -{deletions}\n"
            extension = os.path.splitext(path)[1].lower()
            content = None
            if extension in extension_limits:
                content = await self._get_gitlab_file_content(
                    client, token, base_url, project_id, path, commit_id
                )
            if content is not None and len(content) <= extension_limits.get(
                extension, 0
            ):
                full_content_entries.append(f"{header}{content}")
            else:
                diff_entries.append(f"{header}{diff_text}")
        return self._format_commit_info(full_content_entries, diff_entries)

    async def _build_gitlab_commit_files(
        self,
        client: httpx.AsyncClient,
        token: str,
        base_url: str,
        project_id: int,
        commit_id: str,
        diffs: list[dict[str, Any]],
        extension_limits: dict[str, int] | None,
    ) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        for diff_info in diffs:
            path = diff_info.get("new_path") or diff_info.get("old_path") or ""
            diff_text = diff_info.get("diff") or ""
            additions, deletions = self._count_diff_changes(diff_text)
            is_deleted = bool(diff_info.get("deleted_file"))
            is_added = bool(diff_info.get("new_file"))
            status = "removed" if is_deleted else "added" if is_added else "modified"
            content = None
            extension = os.path.splitext(path)[1].lower()
            if not is_deleted and (
                extension_limits is None or extension in extension_limits
            ):
                content = await self._get_gitlab_file_content(
                    client, token, base_url, project_id, path, commit_id
                )
                if content is not None and extension_limits is not None:
                    if len(content) > extension_limits.get(extension, 0):
                        content = None
            items.append(
                {
                    "filename": path,
                    "status": status,
                    "content": content,
                    "additions": additions,
                    "deletions": deletions,
                    "patch": diff_text or None,
                }
            )
        return items

    @staticmethod
    def _count_diff_changes(diff_text: str) -> tuple[int, int]:
        additions = 0
        deletions = 0
        for line in diff_text.splitlines():
            if line.startswith("+++") or line.startswith("---"):
                continue
            if line.startswith("+"):
                additions += 1
            elif line.startswith("-"):
                deletions += 1
        return additions, deletions

    @staticmethod
    def _format_commit_info(
        full_content_entries: list[str],
        diff_entries: list[str],
    ) -> str:
        sections: list[str] = []
        if full_content_entries:
            sections.append("Changed Files (Full Content):")
            sections.extend(full_content_entries)
        if diff_entries:
            sections.append("Changed Files (OnlyDiff):")
            sections.extend(diff_entries)
        return "\n".join(sections)

    async def search_code(
        self,
        workspace_id: str,
        repo: str,
        query: str,
        branch: str = "main",
        per_page: int = 10,
        page: int = 1,
        language: str | None = None,
    ) -> list[dict[str, Any]]:
        """
        Search code in repository using GitHub/GitLab Search API.
        Returns: [{"file_path", "snippet", "url", "author"}]
        
        Args:
            workspace_id: Workspace ID
            repo: Full repository name (owner/repo)
            query: Search query
            branch: Branch name (default: main)
            per_page: Results per page (default: 10, max: 30)
            page: Page number for pagination (default: 1)
            language: Optional language filter (python, typescript, javascript, go, java, etc.)
        """
        provider = await self._resolve_provider(workspace_id)
        timeout = httpx.Timeout(30.0)

        # Language extension mapping for GitLab filtering
        LANGUAGE_EXTENSIONS: dict[str, list[str]] = {
            "python": [".py"],
            "typescript": [".ts", ".tsx"],
            "javascript": [".js", ".jsx"],
            "go": [".go"],
            "java": [".java"],
            "rust": [".rs"],
            "c": [".c", ".h"],
            "cpp": [".cpp", ".hpp", ".cc", ".cxx"],
            "csharp": [".cs"],
            "ruby": [".rb"],
            "php": [".php"],
            "swift": [".swift"],
            "kotlin": [".kt", ".kts"],
            "scala": [".scala"],
            "sql": [".sql"],
            "html": [".html", ".htm"],
            "css": [".css", ".scss", ".sass", ".less"],
            "yaml": [".yaml", ".yml"],
            "json": [".json"],
            "markdown": [".md"],
            "shell": [".sh", ".bash"],
        }

        if provider.provider == "github":
            async with httpx.AsyncClient(timeout=timeout) as client:
                # GitHub code search
                headers = {
                    "Authorization": f"Bearer {provider.token}",
                    "Accept": "application/vnd.github.text-match+json",
                    "X-GitHub-Api-Version": "2022-11-28",
                }
                
                # Build query with language filter
                search_query = f"{query} repo:{repo}"
                if language:
                    lang_lower = language.lower()
                    search_query += f" language:{lang_lower}"
                
                search_url = f"{GITHUB_API_BASE}/search/code"
                params = {
                    "q": search_query,
                    "per_page": min(per_page, 30),  # GitHub max is 100, but we limit to 30
                    "page": page,
                }
                response = await client.get(search_url, headers=headers, params=params)
                if response.status_code == 403 or response.status_code == 429:
                    raise HTTPException(
                        status_code=response.status_code,
                        detail="GitHub API rate limit exceeded",
                    )
                if response.status_code == 404:
                    raise HTTPException(
                        status_code=404,
                        detail=f"Репозиторий '{repo}' не найден в GitHub"
                    )
                if response.status_code == 422:
                    raise HTTPException(
                        status_code=422,
                        detail="Поисковый запрос слишком короткий или некорректный"
                    )
                if response.status_code >= 400:
                    raise HTTPException(
                        status_code=response.status_code,
                        detail=f"GitHub Search API error: {response.text[:200]}"
                    )
                data = response.json()
                items = data.get("items", [])
                total_count = data.get("total_count", 0)

                results = []
                for item in items[:per_page]:
                    file_path = item.get("path", "")
                    # Get last commit author for this file
                    author = ""
                    try:
                        commits_url = f"{GITHUB_API_BASE}/repos/{repo}/commits"
                        commits_resp = await client.get(
                            commits_url,
                            headers=headers,
                            params={"path": file_path, "per_page": 1},
                        )
                        if commits_resp.status_code == 200:
                            commits = commits_resp.json()
                            if commits:
                                author = (
                                    commits[0].get("commit", {})
                                    .get("author", {})
                                    .get("name", "")
                                )
                    except Exception:
                        pass

                    results.append({
                        "file_path": file_path,
                        "snippet": item.get("text_matches", [{}])[0].get("fragment", "")
                        if item.get("text_matches")
                        else "",
                        "url": item.get("html_url", ""),
                        "author": author,
                        "total_count": total_count,
                        "page": page,
                    })
                return results

        if provider.provider == "gitlab":
            async with httpx.AsyncClient(timeout=timeout) as client:
                project = await self._find_gitlab_project(
                    client, provider.token, provider.base_url, repo
                )
                api_base = provider.base_url or "https://gitlab.com/api/v4"
                web_base = _gitlab_web_base(api_base)
                headers = {"PRIVATE-TOKEN": provider.token}
                search_url = f"{api_base}/projects/{project['id']}/search"
                params: dict[str, Any] = {
                    "scope": "blobs",
                    "search": query,
                    "per_page": min(per_page, 30),
                    "page": page,
                }
                response = await client.get(search_url, headers=headers, params=params)
                if response.status_code == 403 or response.status_code == 429:
                    raise HTTPException(
                        status_code=response.status_code,
                        detail="GitLab API rate limit exceeded",
                    )
                if response.status_code == 404:
                    raise HTTPException(
                        status_code=404,
                        detail=f"Репозиторий '{repo}' не найден в GitLab"
                    )
                if response.status_code >= 400:
                    raise HTTPException(
                        status_code=response.status_code,
                        detail=f"GitLab Search API error: {response.text[:200]}"
                    )
                items = response.json()

                # Filter by language extensions if specified
                if language:
                    lang_lower = language.lower()
                    extensions = LANGUAGE_EXTENSIONS.get(lang_lower, [])
                    if extensions:
                        items = [
                            item for item in items
                            if any(item.get("path", "").endswith(ext) for ext in extensions)
                        ]

                results = []
                for item in items[:per_page]:
                    file_path = item.get("path", "")
                    # Get last commit author for this file
                    author = ""
                    try:
                        commits_url = f"{api_base}/projects/{project['id']}/repository/commits"
                        commits_resp = await client.get(
                            commits_url,
                            headers=headers,
                            params={"path": file_path, "per_page": 1},
                        )
                        if commits_resp.status_code == 200:
                            commits = commits_resp.json()
                            if commits:
                                author = commits[0].get("author_name", "")
                    except Exception:
                        pass

                    results.append({
                        "file_path": file_path,
                        "snippet": item.get("data", "")[:300],
                        "url": f"{web_base}/{repo}/-/blob/{branch}/{file_path}",
                        "author": author,
                        "page": page,
                    })
                return results

        return []

    async def get_file_contributors(
        self,
        workspace_id: str,
        repo: str,
        file_path: str,
        branch: str,
        limit: int = 5,
    ) -> list[dict[str, Any]]:
        """
        Get contributors of a file through commits endpoint with path.
        Returns: [{"author": "username", "date": "2024-01-15", "message": "..."}]
        """
        provider = await self._resolve_provider(workspace_id)
        timeout = httpx.Timeout(30.0)

        if provider.provider == "github":
            async with httpx.AsyncClient(timeout=timeout) as client:
                headers = {
                    "Authorization": f"Bearer {provider.token}",
                    "Accept": "application/vnd.github+json",
                    "X-GitHub-Api-Version": "2022-11-28",
                }
                url = f"{GITHUB_API_BASE}/repos/{repo}/commits"
                params: dict[str, Any] = {"path": file_path, "per_page": limit}
                if branch:
                    # Respect requested branch; without sha GitHub uses default branch only.
                    params["sha"] = branch
                response = await client.get(url, headers=headers, params=params)
                if response.status_code == 422 and branch:
                    # Branch name can be stale/invalid; retry on default branch.
                    fallback_params = {"path": file_path, "per_page": limit}
                    response = await client.get(url, headers=headers, params=fallback_params)
                if response.status_code >= 400:
                    return []
                commits = response.json()

                return [
                    {
                        "sha": commit.get("sha", ""),
                        "author": commit.get("commit", {}).get("author", {}).get("name", ""),
                        "date": commit.get("commit", {}).get("author", {}).get("date", "")[:10],
                        "message": commit.get("commit", {}).get("message", "").split("\n")[0],
                    }
                    for commit in commits
                ]

        if provider.provider == "gitlab":
            async with httpx.AsyncClient(timeout=timeout) as client:
                project = await self._find_gitlab_project(
                    client, provider.token, provider.base_url, repo
                )
                api_base = provider.base_url or "https://gitlab.com/api/v4"
                headers = {"PRIVATE-TOKEN": provider.token}
                url = f"{api_base}/projects/{project['id']}/repository/commits"
                params: dict[str, Any] = {"path": file_path, "per_page": limit}
                if branch:
                    # Respect requested branch; without ref_name GitLab uses default branch.
                    params["ref_name"] = branch
                response = await client.get(url, headers=headers, params=params)
                if response.status_code >= 400 and branch:
                    # Fallback for stale/invalid branch references.
                    fallback_params = {"path": file_path, "per_page": limit, "all": True}
                    response = await client.get(url, headers=headers, params=fallback_params)
                if response.status_code >= 400:
                    return []
                commits = response.json()
                if not commits and branch:
                    # Fallback: if branch ref is not resolvable, try all refs for the file.
                    # This helps when branch metadata in phase1 was stale/renamed.
                    fallback_params = {"path": file_path, "per_page": limit, "all": True}
                    fallback = await client.get(url, headers=headers, params=fallback_params)
                    if fallback.status_code < 400:
                        fallback_data = fallback.json()
                        if isinstance(fallback_data, list):
                            commits = fallback_data

                return [
                    {
                        "sha": commit.get("id", ""),
                        "author": commit.get("author_name", ""),
                        "date": (commit.get("authored_date") or "")[:10],
                        "message": commit.get("message", "").split("\n")[0],
                    }
                    for commit in commits
                ]

        return []

    async def get_repo_tree(
        self,
        workspace_id: str,
        repo: str,
        branch: str = "main",
        path: str = "",
    ) -> tuple[str, list[dict[str, Any]]]:
        """
        Get repository file tree.
        Returns: (provider, [{"path": "...", "type": "tree|blob", "name": "..."}])
        """
        provider = await self._resolve_provider(workspace_id)
        timeout = httpx.Timeout(30.0)

        if provider.provider == "github":
            async with httpx.AsyncClient(timeout=timeout) as client:
                headers = {
                    "Authorization": f"Bearer {provider.token}",
                    "Accept": "application/vnd.github+json",
                    "X-GitHub-Api-Version": "2022-11-28",
                }
                url = f"{GITHUB_API_BASE}/repos/{repo}/git/trees/{branch}"
                params = {"recursive": "1"} if not path else {}
                response = await client.get(url, headers=headers, params=params)
                if response.status_code == 404:
                    raise HTTPException(
                        status_code=404,
                        detail=f"Репозиторий '{repo}' или ветка '{branch}' не найдены в GitHub"
                    )
                if response.status_code in (403, 429):
                    raise HTTPException(
                        status_code=response.status_code,
                        detail="GitHub API rate limit exceeded"
                    )
                if response.status_code >= 400:
                    raise HTTPException(
                        status_code=response.status_code,
                        detail=f"GitHub API error: {response.text[:200]}"
                    )
                data = response.json()
                tree = data.get("tree", [])

                if path:
                    tree = [t for t in tree if t.get("path", "").startswith(path)]

                return provider.provider, [
                    {
                        "path": item.get("path", ""),
                        "type": item.get("type", ""),
                        "name": item.get("path", "").split("/")[-1],
                    }
                    for item in tree
                ]

        if provider.provider == "gitlab":
            async with httpx.AsyncClient(timeout=timeout) as client:
                project = await self._find_gitlab_project(
                    client, provider.token, provider.base_url, repo
                )
                api_base = provider.base_url or "https://gitlab.com/api/v4"
                headers = {"PRIVATE-TOKEN": provider.token}
                url = f"{api_base}/projects/{project['id']}/repository/tree"
                params = {"ref": branch, "recursive": True}
                if path:
                    params["path"] = path
                items = await self._gitlab_paginate(
                    client,
                    url,
                    headers,
                    params=params,
                    not_found_detail=f"Репозиторий '{repo}' или ветка '{branch}' не найдены в GitLab",
                    rate_limit_detail="GitLab API rate limit exceeded",
                )

                return provider.provider, [
                    {
                        "path": item.get("path", ""),
                        "type": item.get("type", ""),
                        "name": item.get("name", ""),
                    }
                    for item in items
                ]

        return provider.provider, []

    async def find_or_create_uploaded_files_repo(
        self, workspace_id: str
    ) -> dict[str, Any]:
        """
        Find repository named 'Uploaded Files' or 'uploaded-files'.
        If multiple found - return the oldest one.
        If none found - create new repository.
        """
        provider = await self._resolve_provider(workspace_id)
        timeout = httpx.Timeout(30.0)

        if provider.provider == "gitlab":
            async with httpx.AsyncClient(timeout=timeout) as client:
                return await self._find_or_create_gitlab_uploaded_repo(
                    client, provider.token, provider.base_url
                )
        if provider.provider == "github":
            async with httpx.AsyncClient(timeout=timeout) as client:
                return await self._find_or_create_github_uploaded_repo(
                    client, provider.token
                )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported git provider",
        )

    async def _find_or_create_gitlab_uploaded_repo(
        self,
        client: httpx.AsyncClient,
        token: str,
        base_url: str | None,
    ) -> dict[str, Any]:
        """Find or create 'Uploaded Files' repository in GitLab."""
        api_base = base_url or "https://gitlab.com/api/v4"
        headers = {"PRIVATE-TOKEN": token}

        # Search for existing repositories
        search_names = ["Uploaded Files", "uploaded-files", "Uploaded-Files"]
        matching_projects = []

        for name in search_names:
            response = await client.get(
                f"{api_base}/projects",
                headers=headers,
                params={"search": name, "owned": "true", "per_page": 100},
            )
            if response.status_code == 200:
                projects = response.json()
                for project in projects:
                    project_name = project.get("name", "").lower()
                    project_path = project.get("path", "").lower()
                    if project_name in ["uploaded files", "uploaded-files"] or project_path in ["uploaded-files", "uploaded_files"]:
                        matching_projects.append(project)

        # If found, return oldest one
        if matching_projects:
            # Sort by created_at ascending (oldest first)
            matching_projects.sort(key=lambda p: p.get("created_at", ""))
            oldest = matching_projects[0]
            return {
                "id": oldest["id"],
                "full_name": oldest.get("path_with_namespace", ""),
                "path_with_namespace": oldest.get("path_with_namespace", ""),
                "default_branch": oldest.get("default_branch") or "main",
            }

        # Create new repository
        create_response = await client.post(
            f"{api_base}/projects",
            headers=headers,
            json={
                "name": "Uploaded Files",
                "path": "uploaded-files",
                "description": "Automatically created repository for file uploads from task management system",
                "visibility": "private",
                "initialize_with_readme": True,
            },
        )
        if create_response.status_code not in (200, 201):
            raise HTTPException(
                status_code=create_response.status_code,
                detail=f"Failed to create GitLab repository: {create_response.text[:200]}",
            )
        new_project = create_response.json()
        return {
            "id": new_project["id"],
            "full_name": new_project.get("path_with_namespace", ""),
            "path_with_namespace": new_project.get("path_with_namespace", ""),
            "default_branch": new_project.get("default_branch") or "main",
        }

    async def _find_or_create_github_uploaded_repo(
        self,
        client: httpx.AsyncClient,
        token: str,
    ) -> dict[str, Any]:
        """Find or create 'Uploaded Files' repository in GitHub."""
        headers = {
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
        }

        # Search for existing repositories
        matching_repos = []
        
        # List user repos
        response = await client.get(
            f"{GITHUB_API_BASE}/user/repos",
            headers=headers,
            params={"per_page": 100, "type": "owner"},
        )
        if response.status_code == 200:
            repos = response.json()
            for repo in repos:
                repo_name = repo.get("name", "").lower()
                if repo_name in ["uploaded files", "uploaded-files", "uploaded_files"]:
                    matching_repos.append(repo)

        # If found, return oldest one
        if matching_repos:
            matching_repos.sort(key=lambda r: r.get("created_at", ""))
            oldest = matching_repos[0]
            return {
                "id": oldest["id"],
                "full_name": oldest.get("full_name", ""),
                "default_branch": oldest.get("default_branch") or "main",
            }

        # Create new repository
        create_response = await client.post(
            f"{GITHUB_API_BASE}/user/repos",
            headers=headers,
            json={
                "name": "uploaded-files",
                "description": "Automatically created repository for file uploads from task management system",
                "private": True,
                "auto_init": True,
            },
        )
        if create_response.status_code not in (200, 201):
            raise HTTPException(
                status_code=create_response.status_code,
                detail=f"Failed to create GitHub repository: {create_response.text[:200]}",
            )
        new_repo = create_response.json()
        return {
            "id": new_repo["id"],
            "full_name": new_repo.get("full_name", ""),
            "default_branch": new_repo.get("default_branch") or "main",
        }

    async def commit_files_to_repo(
        self,
        workspace_id: str,
        repo: str,
        files: list[dict[str, str]],  # [{path, content_b64, encoding}]
        commit_message: str,
        branch: str = "main",
    ) -> dict[str, Any]:
        """
        Create a commit with multiple files.
        GitLab: POST /projects/:id/repository/commits (actions: create/update)
        GitHub: PUT /repos/:owner/:repo/contents/:path for each file
        """
        provider = await self._resolve_provider(workspace_id)
        timeout = httpx.Timeout(60.0)  # Longer timeout for commits

        if provider.provider == "gitlab":
            async with httpx.AsyncClient(timeout=timeout) as client:
                return await self._commit_files_gitlab(
                    client, provider.token, provider.base_url, repo, files, commit_message, branch
                )
        if provider.provider == "github":
            async with httpx.AsyncClient(timeout=timeout) as client:
                return await self._commit_files_github(
                    client, provider.token, repo, files, commit_message, branch
                )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported git provider",
        )

    async def _commit_files_gitlab(
        self,
        client: httpx.AsyncClient,
        token: str,
        base_url: str | None,
        repo: str,
        files: list[dict[str, str]],
        commit_message: str,
        branch: str,
    ) -> dict[str, Any]:
        """Commit multiple files to GitLab in a single commit."""
        api_base = base_url or "https://gitlab.com/api/v4"
        headers = {"PRIVATE-TOKEN": token}

        # Find project
        project = await self._find_gitlab_project(client, token, base_url, repo)
        project_id = project["id"]

        # Build actions for commit
        # GitLab API accepts base64-encoded content directly with encoding="base64"
        # This preserves binary files (PDF, DOCX, XLSX) without corruption
        actions = []
        for f in files:
            actions.append({
                "action": "create",
                "file_path": f["path"],
                "content": f["content_b64"],  # Pass base64 string directly
                "encoding": "base64",          # GitLab decodes on server side
            })

        # Create commit
        response = await client.post(
            f"{api_base}/projects/{project_id}/repository/commits",
            headers=headers,
            json={
                "branch": branch,
                "commit_message": commit_message,
                "actions": actions,
            },
        )
        if response.status_code not in (200, 201):
            raise HTTPException(
                status_code=response.status_code,
                detail=f"Failed to create GitLab commit: {response.text[:200]}",
            )
        result = response.json()
        return {
            "id": result.get("id"),
            "sha": result.get("id"),
            "message": result.get("message"),
        }

    async def _commit_files_github(
        self,
        client: httpx.AsyncClient,
        token: str,
        repo: str,
        files: list[dict[str, str]],
        commit_message: str,
        branch: str,
    ) -> dict[str, Any]:
        """Commit files to GitHub using contents API."""
        headers = {
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
        }

        last_sha = None
        for f in files:
            # Check if file exists to get sha for update
            file_path = f["path"]
            encoded_path = quote(file_path, safe="")
            
            # Try to get existing file
            get_response = await client.get(
                f"{GITHUB_API_BASE}/repos/{repo}/contents/{encoded_path}",
                headers=headers,
                params={"ref": branch},
            )
            
            payload: dict[str, Any] = {
                "message": commit_message,
                "content": f["content_b64"],
                "branch": branch,
            }
            
            if get_response.status_code == 200:
                # File exists, need to include sha for update
                existing = get_response.json()
                payload["sha"] = existing.get("sha")
            
            # Create or update file
            put_response = await client.put(
                f"{GITHUB_API_BASE}/repos/{repo}/contents/{encoded_path}",
                headers=headers,
                json=payload,
            )
            if put_response.status_code not in (200, 201):
                raise HTTPException(
                    status_code=put_response.status_code,
                    detail=f"Failed to commit file to GitHub: {put_response.text[:200]}",
                )
            result = put_response.json()
            last_sha = result.get("commit", {}).get("sha")

        return {
            "sha": last_sha,
            "message": commit_message,
        }
