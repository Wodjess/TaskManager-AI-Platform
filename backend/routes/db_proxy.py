from __future__ import annotations

import os
import re
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy import MetaData, Table, and_, delete, func, insert, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from backend.core.auth import get_current_session
from backend.db.session import engine, get_session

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


def _split_select_items(columns: str) -> List[str]:
    items: List[str] = []
    buffer: List[str] = []
    depth = 0
    for char in columns:
        if char == "," and depth == 0:
            item = "".join(buffer).strip()
            if item:
                items.append(item)
            buffer = []
            continue
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
            if depth < 0:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Invalid select syntax: unbalanced parentheses.",
                )
        buffer.append(char)
    if depth != 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid select syntax: unbalanced parentheses.",
        )
    item = "".join(buffer).strip()
    if item:
        items.append(item)
    return items


@dataclass(frozen=True)
class NestedSelect:
    table: str
    columns: List[str]


def _parse_select_columns(columns: Optional[str]) -> Tuple[List[str], List[NestedSelect]]:
    if not columns or columns.strip() == "*":
        return [], []
    items = _split_select_items(columns)
    base_columns: List[str] = []
    nested: List[NestedSelect] = []
    saw_star = False
    for item in items:
        if "(" in item:
            table_name, _, remainder = item.partition("(")
            if not remainder.endswith(")"):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Invalid nested select syntax.",
                )
            table_name = table_name.strip()
            if not table_name:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Invalid nested select syntax.",
                )
            _validate_identifier(table_name, "table")
            columns_part = remainder[:-1]
            nested_columns = [col.strip() for col in columns_part.split(",") if col.strip()]
            if not nested_columns:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Nested select requires columns.",
                )
            for col in nested_columns:
                _validate_identifier(col, "column")
            nested.append(NestedSelect(table=table_name, columns=nested_columns))
            continue
        item = item.strip()
        if item == "*":
            if base_columns or saw_star:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Wildcard select cannot be combined with explicit columns.",
                )
            saw_star = True
            continue
        if saw_star:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Wildcard select cannot be combined with explicit columns.",
            )
        _validate_identifier(item, "column")
        base_columns.append(item)
    if saw_star:
        base_columns = []
    return base_columns, nested


def _apply_nested_rows(rows: List[Dict[str, Any]], nested: NestedSelect) -> List[Dict[str, Any]]:
    nested_prefix = f"{nested.table}__"
    processed: List[Dict[str, Any]] = []
    for row in rows:
        nested_payload: Dict[str, Any] = {}
        has_value = False
        for col in nested.columns:
            value = row.pop(f"{nested_prefix}{col}", None)
            nested_payload[col] = value
            if value is not None:
                has_value = True
        row[nested.table] = nested_payload if has_value else None
        processed.append(row)
    return processed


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
    columns, nested = _parse_select_columns(payload.columns)

    nested_select = None
    if nested:
        if len(nested) > 1:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Only one nested select is supported.",
            )
        nested_select = nested[0]
        if payload.table != "workspace_members" or nested_select.table != "workspaces":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Nested select is only supported for workspace_members -> workspaces.",
            )
        nested_table = _get_table(nested_select.table)
        if "workspace_id" not in table.c or "id" not in nested_table.c:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Nested select requires workspace_id and id columns.",
            )
        select_columns = []
        if columns:
            select_columns.extend(table.c[col] for col in columns)
        else:
            select_columns.append(table)
        select_columns.extend(
            nested_table.c[col].label(f"{nested_select.table}__{col}") for col in nested_select.columns
        )
        stmt = select(*select_columns).select_from(
            table.outerjoin(nested_table, table.c.workspace_id == nested_table.c.id)
        )
    else:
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
    if nested_select:
        rows = _apply_nested_rows(rows, nested_select)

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
    return {"data": rows, "error": None, "count": len(rows)}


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
    return {"data": rows, "error": None, "count": len(rows)}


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
    count_value = result.rowcount if result.rowcount is not None else len(rows)
    return {"data": rows, "error": None, "count": count_value}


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
    return {"data": rows, "error": None, "count": len(rows)}
