from __future__ import annotations

from typing import List

from pydantic import BaseModel

from .common import Branch


class GetGithubBranchesResponse(BaseModel):
    branches: List[Branch]
