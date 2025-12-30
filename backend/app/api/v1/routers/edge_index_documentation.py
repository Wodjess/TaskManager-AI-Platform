from __future__ import annotations

import hashlib
import logging
import uuid
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.routers.edge_estimate_commit_hours import _resolve_workspace_access
from app.core.deps import get_db
from app.db.models.documentation_embedding import DocumentationEmbedding
from app.schemas.edge_index_documentation import EdgeIndexDocumentationResponse
from app.services.ai_client import AIClient

router = APIRouter(prefix="/edge", tags=["edge-documentation"])

DOCUMENTATION_DIR_NAME = "Documentation"
EMBEDDING_MODEL = "text-embedding-3-large"
EMBEDDING_DIMENSIONS = 1536
ACTION_KEY = "documentation_embeddings"
MAX_CHARS = 2000

logger = logging.getLogger(__name__)


def _find_documentation_root(start: Path) -> Path:
    for parent in [start, *start.parents]:
        candidate = parent / DOCUMENTATION_DIR_NAME
        if candidate.is_dir():
            return candidate
    raise HTTPException(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        detail="Documentation directory not found",
    )


def _read_text(file_path: Path) -> str:
    return file_path.read_text(encoding="utf-8", errors="replace")


def _calculate_sha(text_value: str) -> str:
    return hashlib.sha256(text_value.encode("utf-8")).hexdigest()


def _split_into_chunks(text_value: str, max_chars: int = MAX_CHARS) -> list[str]:
    normalized = text_value.replace("\r\n", "\n").strip()
    if not normalized:
        return [""]
    paragraphs = [part.strip() for part in normalized.split("\n\n") if part.strip()]
    chunks: list[str] = []
    current = ""
    for paragraph in paragraphs:
        candidate = f"{current}\n\n{paragraph}".strip() if current else paragraph
        if len(candidate) <= max_chars:
            current = candidate
            continue
        if current:
            chunks.append(current)
        if len(paragraph) <= max_chars:
            current = paragraph
            continue
        words = paragraph.split()
        buffer = ""
        for word in words:
            if len(buffer) + len(word) + 1 <= max_chars:
                buffer = f"{buffer} {word}".strip()
            else:
                if buffer:
                    chunks.append(buffer)
                buffer = word
        current = buffer
    if current:
        chunks.append(current)
    return chunks or [normalized]


def _build_chunk_paths(relative_path: str, chunk_count: int) -> list[str]:
    if chunk_count <= 1:
        return [relative_path]
    return [f"{relative_path}#chunk-{index + 1}" for index in range(chunk_count)]


def _embedding_to_vector_literal(embedding: list[float]) -> str:
    return "[" + ", ".join(str(value) for value in embedding) + "]"


async def _upsert_embedding(
    db: AsyncSession,
    file_path: str,
    file_sha: str,
    content: str,
    embedding: list[float],
    workspace_id: uuid.UUID,
) -> None:
    embedding_literal = _embedding_to_vector_literal(embedding)
    query = text(
        """
        INSERT INTO documentation_embeddings (
            file_path,
            file_sha,
            content,
            embedding,
            workspace_id,
            updated_at
        )
        VALUES (
            :file_path,
            :file_sha,
            :content,
            :embedding::vector,
            :workspace_id,
            :updated_at
        )
        ON CONFLICT (file_path, workspace_id)
        DO UPDATE SET
            file_sha = EXCLUDED.file_sha,
            content = EXCLUDED.content,
            embedding = EXCLUDED.embedding,
            updated_at = EXCLUDED.updated_at
        """
    )
    await db.execute(
        query,
        {
            "file_path": file_path,
            "file_sha": file_sha,
            "content": content,
            "embedding": embedding_literal,
            "workspace_id": workspace_id,
            "updated_at": datetime.now(timezone.utc),
        },
    )


@router.post(
    "/index-documentation",
    response_model=EdgeIndexDocumentationResponse,
)
async def index_documentation(
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeIndexDocumentationResponse:
    workspace_header = request.headers.get("x-workspace-id")
    _, workspace_id = await _resolve_workspace_access(db, request, workspace_header)
    try:
        workspace_uuid = uuid.UUID(workspace_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid workspace ID",
        ) from exc

    documentation_root = _find_documentation_root(Path(__file__).resolve())
    txt_files = sorted(documentation_root.rglob("*.txt"))

    result = await db.execute(
        select(DocumentationEmbedding.file_path, DocumentationEmbedding.file_sha).where(
            DocumentationEmbedding.workspace_id == workspace_uuid
        )
    )
    existing = result.all()
    existing_map = {row.file_path: row.file_sha for row in existing}

    ai_client = AIClient(db)

    total_files = len(txt_files)
    total_chunks = 0
    indexed = 0
    updated = 0
    skipped = 0
    errors = 0
    current_paths: set[str] = set()

    for file_path in txt_files:
        relative_path = file_path.relative_to(documentation_root).as_posix()
        content = _read_text(file_path)
        file_sha = _calculate_sha(content)
        chunks = _split_into_chunks(content)
        chunk_paths = _build_chunk_paths(relative_path, len(chunks))
        total_chunks += len(chunks)

        if all(existing_map.get(path) == file_sha for path in chunk_paths):
            skipped += len(chunks)
            current_paths.update(chunk_paths)
            continue

        for chunk_path, chunk_content in zip(chunk_paths, chunks):
            current_paths.add(chunk_path)
            try:
                embedding = await ai_client.embed_text(
                    action_key=ACTION_KEY,
                    workspace_id=workspace_uuid,
                    input_text=chunk_content,
                    model=EMBEDDING_MODEL,
                    dimensions=EMBEDDING_DIMENSIONS,
                )
                await _upsert_embedding(
                    db,
                    file_path=chunk_path,
                    file_sha=file_sha,
                    content=chunk_content,
                    embedding=embedding,
                    workspace_id=workspace_uuid,
                )
                if existing_map.get(chunk_path):
                    updated += 1
                else:
                    indexed += 1
            except HTTPException as exc:
                logger.warning(
                    "Failed to index %s: %s", chunk_path, exc.detail, exc_info=True
                )
                errors += 1
        await db.commit()

    obsolete_paths = [path for path in existing_map if path not in current_paths]
    deleted = 0
    if obsolete_paths:
        batch_size = 50
        for start in range(0, len(obsolete_paths), batch_size):
            batch = obsolete_paths[start : start + batch_size]
            await db.execute(
                delete(DocumentationEmbedding).where(
                    DocumentationEmbedding.workspace_id == workspace_uuid,
                    DocumentationEmbedding.file_path.in_(batch),
                )
            )
            deleted += len(batch)
        await db.commit()

    return EdgeIndexDocumentationResponse(
        success=True,
        summary={
            "total_files": total_files,
            "total_chunks": total_chunks,
            "indexed": indexed,
            "updated": updated,
            "skipped": skipped,
            "deleted": deleted,
            "errors": errors,
        },
    )
