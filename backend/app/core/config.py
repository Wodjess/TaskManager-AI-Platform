import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    database_url: str = os.getenv("DATABASE_URL", "")
    jwt_secret_key: str = os.getenv("JWT_SECRET_KEY", "")
    jwt_algorithm: str = os.getenv("JWT_ALGORITHM", "HS256")
    access_token_exp_minutes: int = int(os.getenv("ACCESS_TOKEN_EXP_MINUTES", "30"))
    refresh_token_exp_days: int = int(os.getenv("REFRESH_TOKEN_EXP_DAYS", "30"))
    gitlab_base_url: str = os.getenv("GITLAB_BASE_URL", "")
    cron_secret: str = os.getenv("CRON_SECRET", "")


settings = Settings()
