from datetime import datetime

from pydantic import BaseModel


class ProfileResponse(BaseModel):
    id: str
    user_id: str
    username: str | None
    full_name: str | None
    created_at: datetime
    updated_at: datetime
    salary: float
    penalty_percentage: float
    bonus_percentage: float
    safety_score: float
    safety_score_last_updated: datetime
    auto_time_enabled: bool
    gitlab_username: str | None
    git_email: str | None
    timezone: str
    job_title: str | None


class ProfileUpdateRequest(BaseModel):
    username: str | None = None
    full_name: str | None = None
    salary: float | None = None
    penalty_percentage: float | None = None
    bonus_percentage: float | None = None
    safety_score: float | None = None
    safety_score_last_updated: datetime | None = None
    auto_time_enabled: bool | None = None
    gitlab_username: str | None = None
    git_email: str | None = None
    timezone: str | None = None
    job_title: str | None = None
