from __future__ import annotations

from typing import List

from pydantic import BaseModel

from .common import GitRepo


class GetGitlabReposResponse(BaseModel):
    repos: List[GitRepo]
    provider: str
