from __future__ import annotations

from typing import List

from pydantic import BaseModel

from .common import Commit


class GetGithubCommitsResponse(BaseModel):
    commits: List[Commit]
