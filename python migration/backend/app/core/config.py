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
)
