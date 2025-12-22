from __future__ import annotations

from typing import List

from pydantic import BaseModel

from .common import Commit


class GetGitlabCommitsResponse(BaseModel):
    commits: List[Commit]
    provider: str
