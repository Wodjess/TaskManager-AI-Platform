from __future__ import annotations

from typing import List, Optional

from pydantic import BaseModel

from .common import CommitInfo


class CommitFile(BaseModel):
    filename: str
    status: str
    content: Optional[str] = None
    additions: int
    deletions: int
    patch: Optional[str] = None


class GetCommitFilesResponse(BaseModel):
    files: List[CommitFile]
    commit: CommitInfo
    buildScript: Optional[str] = None
    provider: str
