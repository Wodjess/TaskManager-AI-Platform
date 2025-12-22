from __future__ import annotations

import os
import secrets
import sqlite3
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Optional

DEFAULT_DB_PATH = Path(__file__).resolve().parent.parent / "auth_sessions.db"


def _get_db_path() -> Path:
    db_path = os.getenv("AUTH_DB_PATH")
    if db_path:
        return Path(db_path)
    return DEFAULT_DB_PATH


def _get_connection() -> sqlite3.Connection:
    db_path = _get_db_path()
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    _init_db(conn)
    return conn


def _init_db(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS auth_sessions (
            user_id TEXT NOT NULL,
            token TEXT PRIMARY KEY,
            expires_at TEXT NOT NULL,
            created_at TEXT NOT NULL
        )
        """
    )
    conn.commit()


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


@dataclass(frozen=True)
class AuthSession:
    user_id: str
    token: str
    expires_at: datetime
    created_at: datetime


def create_session(user_id: str, ttl_seconds: int) -> AuthSession:
    token = secrets.token_urlsafe(32)
    now = _utc_now()
    expires_at = now + timedelta(seconds=ttl_seconds)
    with _get_connection() as conn:
        conn.execute(
            """
            INSERT INTO auth_sessions (user_id, token, expires_at, created_at)
            VALUES (?, ?, ?, ?)
            """,
            (user_id, token, expires_at.isoformat(), now.isoformat()),
        )
        conn.commit()
    return AuthSession(user_id=user_id, token=token, expires_at=expires_at, created_at=now)


def get_session(token: str) -> Optional[AuthSession]:
    with _get_connection() as conn:
        row = conn.execute(
            """
            SELECT user_id, token, expires_at, created_at
            FROM auth_sessions
            WHERE token = ?
            """,
            (token,),
        ).fetchone()
    if not row:
        return None
    return AuthSession(
        user_id=row["user_id"],
        token=row["token"],
        expires_at=datetime.fromisoformat(row["expires_at"]),
        created_at=datetime.fromisoformat(row["created_at"]),
    )


def delete_session(token: str) -> None:
    with _get_connection() as conn:
        conn.execute("DELETE FROM auth_sessions WHERE token = ?", (token,))
        conn.commit()


def delete_expired_sessions(reference_time: Optional[datetime] = None) -> int:
    if reference_time is None:
        reference_time = _utc_now()
    with _get_connection() as conn:
        cursor = conn.execute(
            "DELETE FROM auth_sessions WHERE expires_at <= ?",
            (reference_time.isoformat(),),
        )
        conn.commit()
        return cursor.rowcount
