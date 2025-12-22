from __future__ import annotations

import os
import re
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy import MetaData, Table, and_, delete, func, insert, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import get_current_session
from app.db.session import engine, get_session

router = APIRouter(prefix="/db", tags=["db"])

_IDENTIFIER_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_metadata = MetaData()
_table_cache: Dict[str, Table] = {}
_allowed_tables: Optional[set[str]] = None


def _get_allowed_tables() -> Optional[set[str]]:
    global _allowed_tables
    if _allowed_tables is None:
        value = os.getenv("DB_PROXY_ALLOWED_TABLES", "").strip()
        if not value:
            _allowed_tables = set()
        else:
            _allowed_tables = {item.strip() for item in value.split(",") if item.strip()}
    return _allowed_tables or None


def _ensure_table_allowed(name: str) -> None:
    allowed = _get_allowed_tables()
    if allowed is not None and name not in allowed:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Table is not allowed")


def _validate_identifier(value: str, label: str) -> None:
    if value == "*":
        return
    if not _IDENTIFIER_RE.match(value):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Invalid {label}: {value}")


def _get_table(name: str) -> Table:
    _validate_identifier(name, "table")
    _ensure_table_allowed(name)
    if name in _table_cache:
        return _table_cache[name]
    table = Table(name, _metadata, autoload_with=engine.sync_engine)
    _table_cache[name] = table
    return table


def _parse_columns(columns: Optional[str]) -> List[str]:
    if not columns or columns.strip() == "*":
        return []
    if "(" in columns or ")" in columns:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Nested selects are not supported yet.")
    parsed = [col.strip() for col in columns.split(",") if col.strip()]
    for col in parsed:
        _validate_identifier(col, "column")
    return parsed


class Filter(BaseModel):
    column: str
    op: str
    value: Any


class SelectRequest(BaseModel):
    table: str
    columns: Optional[str] = "*"
    filters: List[Filter] = []
    order_by: Optional[str] = None
    ascending: bool = True
    limit: Optional[int] = None
    offset: Optional[int] = None
    count: Optional[str] = None
    head: bool = False
    single: Optional[str] = None


class InsertRequest(BaseModel):
    table: str
    values: List[Dict[str, Any]] | Dict[str, Any]
    returning: Optional[str] = "*"


class UpdateRequest(BaseModel):
    table: str
    values: Dict[str, Any]
    filters: List[Filter] = []
    returning: Optional[str] = "*"


class DeleteRequest(BaseModel):
    table: str
    filters: List[Filter] = []
    returning: Optional[str] = None


class RpcRequest(BaseModel):
    function: str
    params: Dict[str, Any] = {}


def _build_filters(table: Table, filters: List[Filter]):
    clauses = []
    for f in filters:
        _validate_identifier(f.column, "column")
        column = table.c.get(f.column)
        if column is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Unknown column {f.column}")
        if f.op == "eq":
            clauses.append(column == f.value)
        elif f.op == "in":
            if not isinstance(f.value, list):
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="IN filter requires list value")
            clauses.append(column.in_(f.value))
        else:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Unsupported filter op: {f.op}")
    return and_(*clauses) if clauses else None


def _rows_to_dicts(rows) -> List[Dict[str, Any]]:
    return [dict(row._mapping) for row in rows]


@router.post("/select")
async def select_rows(
    payload: SelectRequest,
    db: AsyncSession = Depends(get_session),
    _session=Depends(get_current_session),
) -> Dict[str, Any]:
    table = _get_table(payload.table)
    filters_clause = _build_filters(table, payload.filters)
    columns = _parse_columns(payload.columns)

    if columns:
        stmt = select(*(table.c[col] for col in columns))
    else:
        stmt = select(table)

    if filters_clause is not None:
        stmt = stmt.where(filters_clause)

    if payload.order_by:
        _validate_identifier(payload.order_by, "column")
        order_col = table.c.get(payload.order_by)
        if not order_col:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown order column")
        stmt = stmt.order_by(order_col.asc() if payload.ascending else order_col.desc())

    if payload.limit:
        stmt = stmt.limit(payload.limit)
    if payload.offset:
        stmt = stmt.offset(payload.offset)

    count_value = None
    if payload.count == "exact":
        count_stmt = select(func.count()).select_from(table)
        if filters_clause is not None:
            count_stmt = count_stmt.where(filters_clause)
        count_result = await db.execute(count_stmt)
        count_value = count_result.scalar_one()

    if payload.head:
        return {"data": [], "error": None, "count": count_value}

    result = await db.execute(stmt)
    rows = _rows_to_dicts(result.fetchall())

    if payload.single == "single" and not rows:
        return {"data": None, "error": "No rows returned", "count": count_value}
    if payload.single in {"single", "maybe"}:
        return {"data": rows[0] if rows else None, "error": None, "count": count_value}

    return {"data": rows, "error": None, "count": count_value}


@router.post("/insert")
async def insert_rows(
    payload: InsertRequest,
    db: AsyncSession = Depends(get_session),
    _session=Depends(get_current_session),
) -> Dict[str, Any]:
    table = _get_table(payload.table)
    values = payload.values
    stmt = insert(table).values(values)
    returning_columns = _parse_columns(payload.returning or "*")
    if returning_columns:
        stmt = stmt.returning(*(table.c[col] for col in returning_columns))
    else:
        stmt = stmt.returning(table)
    result = await db.execute(stmt)
    await db.commit()
    rows = _rows_to_dicts(result.fetchall())
    return {"data": rows, "error": None}


@router.post("/update")
async def update_rows(
    payload: UpdateRequest,
    db: AsyncSession = Depends(get_session),
    _session=Depends(get_current_session),
) -> Dict[str, Any]:
    table = _get_table(payload.table)
    filters_clause = _build_filters(table, payload.filters)
    if filters_clause is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Update requires filters")
    stmt = update(table).where(filters_clause).values(payload.values)
    returning_columns = _parse_columns(payload.returning or "*")
    if returning_columns:
        stmt = stmt.returning(*(table.c[col] for col in returning_columns))
    else:
        stmt = stmt.returning(table)
    result = await db.execute(stmt)
    await db.commit()
    rows = _rows_to_dicts(result.fetchall())
    return {"data": rows, "error": None}


@router.post("/delete")
async def delete_rows(
    payload: DeleteRequest,
    db: AsyncSession = Depends(get_session),
    _session=Depends(get_current_session),
) -> Dict[str, Any]:
    table = _get_table(payload.table)
    filters_clause = _build_filters(table, payload.filters)
    if filters_clause is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Delete requires filters")
    stmt = delete(table).where(filters_clause)
    if payload.returning:
        returning_columns = _parse_columns(payload.returning)
        if returning_columns:
            stmt = stmt.returning(*(table.c[col] for col in returning_columns))
        else:
            stmt = stmt.returning(table)
    result = await db.execute(stmt)
    await db.commit()
    rows = _rows_to_dicts(result.fetchall()) if payload.returning else []
    return {"data": rows, "error": None}


@router.post("/rpc")
async def rpc_call(
    payload: RpcRequest,
    db: AsyncSession = Depends(get_session),
    _session=Depends(get_current_session),
) -> Dict[str, Any]:
    _validate_identifier(payload.function, "function")
    placeholders = ", ".join([f":{key}" for key in payload.params.keys()])
    stmt = text(f"select * from {payload.function}({placeholders})")
    result = await db.execute(stmt, payload.params)
    rows = _rows_to_dicts(result.fetchall())
    return {"data": rows, "error": None}
