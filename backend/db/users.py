from __future__ import annotations

import os
import sqlite3
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

DEFAULT_DB_PATH = Path(__file__).resolve().parent.parent / "users.db"


def _get_db_path() -> Path:
    db_path = os.getenv("USERS_DB_PATH")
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
        CREATE TABLE IF NOT EXISTS users (
            user_id TEXT PRIMARY KEY,
            password_hash TEXT NOT NULL,
            created_at TEXT NOT NULL
        )
        """
    )
    conn.commit()


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


@dataclass(frozen=True)
class User:
    user_id: str
    password_hash: str
    created_at: datetime


def create_user(user_id: str, password_hash: str) -> User:
    now = _utc_now()
    with _get_connection() as conn:
        conn.execute(
            """
            INSERT INTO users (user_id, password_hash, created_at)
            VALUES (?, ?, ?)
            """,
            (user_id, password_hash, now.isoformat()),
        )
        conn.commit()
    return User(user_id=user_id, password_hash=password_hash, created_at=now)


def get_user(user_id: str) -> Optional[User]:
    with _get_connection() as conn:
        row = conn.execute(
            """
            SELECT user_id, password_hash, created_at
            FROM users
            WHERE user_id = ?
            """,
            (user_id,),
        ).fetchone()
    if not row:
        return None
    return User(
        user_id=row["user_id"],
        password_hash=row["password_hash"],
        created_at=datetime.fromisoformat(row["created_at"]),
    )
