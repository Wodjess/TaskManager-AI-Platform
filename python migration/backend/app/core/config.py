from __future__ import annotations

from dataclasses import dataclass
import os


def _get_env(name: str, default: str | None = None) -> str:
    value = os.getenv(name)
    if value is None:
        if default is None:
            raise RuntimeError(f"Missing required environment variable: {name}")
        return default
    return value


def _get_int(name: str, default: int) -> int:
    value = os.getenv(name)
    if value is None:
        return default
    try:
        return int(value)
    except ValueError as exc:
        raise RuntimeError(f"Invalid integer for {name}: {value}") from exc


@dataclass(frozen=True)
class Settings:
    database_url: str
    db_pool_size: int
    db_max_overflow: int
    db_pool_timeout: int
    db_pool_recycle: int
    db_echo: bool
    frontend_origin: str
    auth_allow_signup: bool
    auth_bootstrap_user: str
    auth_bootstrap_password: str
    llm_provider: str
    llm_model: str
    openai_api_key: str
    deepseek_api_key: str
    gitlab_token: str
    gitlab_url: str
    github_token: str


settings = Settings(
    database_url=_get_env(
        "DATABASE_URL",
        "postgresql+asyncpg://postgres:postgres@localhost:5432/taskmanager",
    ),
    db_pool_size=_get_int("DB_POOL_SIZE", 5),
    db_max_overflow=_get_int("DB_MAX_OVERFLOW", 10),
    db_pool_timeout=_get_int("DB_POOL_TIMEOUT", 30),
    db_pool_recycle=_get_int("DB_POOL_RECYCLE", 1800),
    db_echo=os.getenv("DB_ECHO", "false").lower() in {"1", "true", "yes"},
    frontend_origin=_get_env("FRONTEND_ORIGIN", "http://localhost:5173"),
    auth_allow_signup=os.getenv("AUTH_ALLOW_SIGNUP", "true").lower() in {"1", "true", "yes"},
    auth_bootstrap_user=_get_env("AUTH_BOOTSTRAP_USER", "admin"),
    auth_bootstrap_password=_get_env("AUTH_BOOTSTRAP_PASSWORD", "admin123"),
    llm_provider=_get_env("LLM_PROVIDER", "openai"),
    llm_model=_get_env("LLM_MODEL", "gpt-4o-mini"),
    openai_api_key=_get_env("OPENAI_API_KEY", "changeme"),
    deepseek_api_key=_get_env("DEEPSEEK_API_KEY", "changeme"),
    gitlab_token=_get_env("GITLAB_TOKEN", "changeme"),
    gitlab_url=_get_env("GITLAB_URL", "https://gitlab.com"),
    github_token=_get_env("GITHUB_TOKEN", "changeme"),
)
