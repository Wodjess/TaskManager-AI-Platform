from __future__ import annotations

from typing import AsyncIterator

from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.core.config import settings


def _normalize_database_url(url: str) -> str:
    """Normalize DB connection string for SQLAlchemy asyncpg engine.

    Accepts typical Postgres URLs like:
      - postgresql://user:pass@host:5432/db
      - postgres://user:pass@host:5432/db
    And converts them into:
      - postgresql+asyncpg://...

    Also strips optional surrounding quotes (common in .env files).
    """

    if not url:
        return url

    url = url.strip().strip('"').strip("'")
    if url.startswith('postgres://'):
        url = 'postgresql://' + url[len('postgres://'):]

    # Add asyncpg driver if missing.
    if url.startswith('postgresql://') and '+asyncpg' not in url:
        url = url.replace('postgresql://', 'postgresql+asyncpg://', 1)

    return url


DATABASE_URL = _normalize_database_url(settings.database_url)

if not DATABASE_URL:
    raise RuntimeError(
        "DATABASE_URL is not set. Add DATABASE_URL=<postgres connection string> to .env"
    )

engine = create_async_engine(
    DATABASE_URL,
    pool_pre_ping=True,
    echo=settings.sql_echo,
)
SessionLocal = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)


async def get_session() -> AsyncIterator[AsyncSession]:
    async with SessionLocal() as session:
        yield session
