from __future__ import annotations

from dataclasses import dataclass
from typing import List, Optional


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


def list_branches(repo: str) -> List[Branch]:
    return []


def list_commits(repo: str, branch: Optional[str] = None, author: Optional[str] = None) -> List[Commit]:
    return []


def list_repos() -> List[Repo]:
    return []


def get_commit_files(repo: str, commit_sha: str, branch: Optional[str]) -> CommitFilesResponse:
    return CommitFilesResponse(
        files=[],
        commit=CommitInfo(
            sha=commit_sha,
            message="",
            author="",
            date="",
            url="",
            branch=branch or "unknown",
        ),
        buildScript=None,
        provider="unknown",
    )
