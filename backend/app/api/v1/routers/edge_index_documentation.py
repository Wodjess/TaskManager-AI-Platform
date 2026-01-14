from __future__ import annotations

import base64
import hashlib
import logging
import uuid
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.routers.edge_estimate_commit_hours import _resolve_workspace_access
from app.core.deps import get_db
from app.db.models.documentation_embedding import DocumentationEmbedding
from app.db.models.workspace_secret import WorkspaceSecret
from app.schemas.edge_index_documentation import EdgeIndexDocumentationResponse
from app.services.ai_client import AIClient
from app.services.git_providers import GitProviderService

DOC_PROJECT_ID_KEY = "documentation_project_id"

router = APIRouter(prefix="/edge", tags=["edge-documentation"])

DOCUMENTATION_PROJECT = "Documentation"
EMBEDDING_MODEL = "text-embedding-3-large"
EMBEDDING_DIMENSIONS = 1536
ACTION_KEY = "documentation_embeddings"
MAX_CHARS = 2000

logger = logging.getLogger(__name__)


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


async def _ensure_unique_constraint(db: AsyncSession) -> None:
    """Ensure UNIQUE constraint exists on (file_path, workspace_id)."""
    check_query = text("""
        SELECT 1 FROM pg_constraint c
        JOIN pg_class r ON r.oid = c.conrelid
        JOIN pg_namespace ns ON ns.oid = r.relnamespace
        WHERE ns.nspname = 'public'
          AND r.relname = 'documentation_embeddings'
          AND c.contype = 'u'
          AND c.conname = 'documentation_embeddings_file_path_workspace_key'
    """)
    result = await db.execute(check_query)
    if result.scalar() is None:
        logger.info("UNIQUE constraint missing, creating it...")
        # Remove duplicates first - keep the most recent one
        dedup_query = text("""
            WITH ranked AS (
                SELECT id, row_number() OVER (
                    PARTITION BY file_path, workspace_id
                    ORDER BY updated_at DESC, created_at DESC, id DESC
                ) AS rn
                FROM documentation_embeddings
            )
            DELETE FROM documentation_embeddings
            WHERE id IN (SELECT id FROM ranked WHERE rn > 1)
        """)
        del_result = await db.execute(dedup_query)
        logger.info("Deleted %d duplicate embeddings", del_result.rowcount)

        # Create constraint
        create_query = text("""
            ALTER TABLE documentation_embeddings
            ADD CONSTRAINT documentation_embeddings_file_path_workspace_key
            UNIQUE (file_path, workspace_id)
        """)
        await db.execute(create_query)
        await db.commit()
        logger.info("Created UNIQUE constraint on documentation_embeddings")


async def _upsert_embedding(
    db: AsyncSession,
    file_path: str,
    file_sha: str,
    content: str,
    embedding: list[float],
    workspace_id: uuid.UUID,
) -> None:
    logger.debug(
        "Upserting embedding: file_path=%s, workspace_id=%s, sha=%s",
        file_path, workspace_id, file_sha[:16] if file_sha else "empty"
    )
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
            CAST(:embedding AS vector),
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


async def _fetch_github_repo_tree(
    base_url: str,
    token: str,
    repo_full_name: str,
    branch: str,
) -> list[dict[str, Any]]:
    headers = {
        "Authorization": f"token {token}",
        "Accept": "application/vnd.github+json",
    }
    url = f"{base_url.rstrip('/')}/repos/{repo_full_name}/git/trees/{branch}"
    params = {"recursive": "1"}
    async with httpx.AsyncClient(timeout=httpx.Timeout(60.0)) as client:
        resp = await client.get(url, headers=headers, params=params)
    if resp.status_code >= 400:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"GitHub tree error: {resp.text}",
        )
    payload = resp.json()
    tree = payload.get("tree") or []
    return [item for item in tree if item.get("type") == "blob"]


async def _fetch_github_file_content(
    base_url: str,
    token: str,
    repo_full_name: str,
    branch: str,
    path: str,
) -> str:
    headers = {
        "Authorization": f"token {token}",
        "Accept": "application/vnd.github+json",
    }
    url = f"{base_url.rstrip('/')}/repos/{repo_full_name}/contents/{path}"
    params = {"ref": branch}
    async with httpx.AsyncClient(timeout=httpx.Timeout(60.0)) as client:
        resp = await client.get(url, headers=headers, params=params)
    if resp.status_code >= 400:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"GitHub content error: {resp.text}",
        )
    data = resp.json()
    content_b64 = data.get("content")
    if not content_b64:
        return ""
    try:
        return base64.b64decode(content_b64).decode("utf-8", errors="replace")
    except Exception:
        return ""


async def _get_saved_doc_project_id(db: AsyncSession, workspace_id: uuid.UUID) -> int | None:
    """Get saved Documentation project ID from workspace_secrets."""
    result = await db.execute(
        select(WorkspaceSecret).where(
            WorkspaceSecret.workspace_id == workspace_id,
            WorkspaceSecret.secret_key == DOC_PROJECT_ID_KEY
        )
    )
    secret = result.scalar_one_or_none()
    if secret:
        try:
            return int(secret.secret_value)
        except (ValueError, TypeError):
            return None
    return None


async def _save_doc_project_id(db: AsyncSession, workspace_id: uuid.UUID, project_id: int) -> None:
    """Save Documentation project ID to workspace_secrets."""
    existing = await db.execute(
        select(WorkspaceSecret).where(
            WorkspaceSecret.workspace_id == workspace_id,
            WorkspaceSecret.secret_key == DOC_PROJECT_ID_KEY
        )
    )
    secret = existing.scalar_one_or_none()
    if secret:
        secret.secret_value = str(project_id)
        secret.updated_at = datetime.now(timezone.utc)
    else:
        db.add(WorkspaceSecret(
            workspace_id=workspace_id,
            secret_key=DOC_PROJECT_ID_KEY,
            secret_value=str(project_id)
        ))
    await db.commit()
    logger.info("Saved documentation_project_id=%d for workspace=%s", project_id, workspace_id)


async def _fetch_gitlab_project(
    base_url: str,
    token: str,
    project_name: str,
    saved_project_id: int | None = None,
) -> dict[str, Any]:
    headers = {"PRIVATE-TOKEN": token}
    
    # If we have a saved project ID, try to use it directly first
    if saved_project_id:
        url = f"{base_url.rstrip('/')}/projects/{saved_project_id}"
        async with httpx.AsyncClient(timeout=httpx.Timeout(60.0)) as client:
            resp = await client.get(url, headers=headers)
        if resp.status_code == 200:
            project = resp.json()
            if project.get("name") == project_name:
                logger.info(
                    "Using saved project: id=%d, path=%s",
                    saved_project_id, project.get("path_with_namespace")
                )
                return project
        # Project not found or name changed - fall through to search
        logger.warning(
            "Saved project_id=%d not found or name changed, searching...",
            saved_project_id
        )
    
    # Search for project, sorted by created_at ASC to get the oldest one first
    url = f"{base_url.rstrip('/')}/projects"
    params = {
        "search": project_name,
        "per_page": 100,
        "order_by": "created_at",
        "sort": "asc",
    }
    async with httpx.AsyncClient(timeout=httpx.Timeout(60.0)) as client:
        resp = await client.get(url, headers=headers, params=params)
    if resp.status_code >= 400:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"GitLab projects error: {resp.text}",
        )
    projects = resp.json() or []
    # Take the OLDEST project with exact name match
    exact = next((p for p in projects if p.get("name") == project_name), None)
    if exact:
        logger.info(
            "Found project by search: id=%d, path=%s, created_at=%s",
            exact.get("id"), exact.get("path_with_namespace"), exact.get("created_at")
        )
        return exact
    if projects:
        return projects[0]
    raise HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail=f"Documentation project '{project_name}' not found in GitLab",
    )


async def _fetch_gitlab_tree(
    base_url: str,
    token: str,
    project_id: int,
    branch: str,
) -> list[dict[str, Any]]:
    headers = {"PRIVATE-TOKEN": token}
    url = f"{base_url.rstrip('/')}/projects/{project_id}/repository/tree"

    items: list[dict[str, Any]] = []
    page = 1
    per_page = 100

    async with httpx.AsyncClient(timeout=httpx.Timeout(60.0)) as client:
        while True:
            resp = await client.get(
                url,
                headers=headers,
                params={
                    "ref": branch,
                    "recursive": "true",
                    "per_page": per_page,
                    "page": page,
                },
            )
            if resp.status_code >= 400:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail=f"GitLab tree error: {resp.text}",
                )
            batch = resp.json() or []
            if not batch:
                break
            items.extend(batch)
            if len(batch) < per_page:
                break
            page += 1

    return [item for item in items if item.get("type") == "blob"]


async def _fetch_gitlab_file_content(
    base_url: str,
    token: str,
    project_id: int,
    branch: str,
    file_path: str,
) -> str:
    headers = {"PRIVATE-TOKEN": token}
    encoded_path = quote(file_path, safe="")
    url = f"{base_url.rstrip('/')}/projects/{project_id}/repository/files/{encoded_path}"
    params = {"ref": branch}
    async with httpx.AsyncClient(timeout=httpx.Timeout(60.0)) as client:
        resp = await client.get(url, headers=headers, params=params)
    if resp.status_code >= 400:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"GitLab content error: {resp.text}",
        )
    data = resp.json() or {}
    content_b64 = data.get("content")
    if not content_b64:
        return ""
    try:
        return base64.b64decode(content_b64).decode("utf-8", errors="replace")
    except Exception:
        return ""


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

    return await run_index_documentation(db, workspace_uuid)


async def run_index_documentation(
    db: AsyncSession,
    workspace_uuid: uuid.UUID,
) -> EdgeIndexDocumentationResponse:
    """Internal helper to (re)index documentation embeddings for a workspace.

    Used by /edge/index-documentation and by internal cron flows.
    """
    # Ensure UNIQUE constraint exists before indexing
    await _ensure_unique_constraint(db)

    service = GitProviderService(db)
    provider = await service.get_provider_config(workspace_id=str(workspace_uuid))

    provider_kind = provider.provider
    github_base_url = provider.base_url or "https://api.github.com"

    # Locate Documentation repo/project and collect .txt files
    files: list[dict[str, Any]] = []
    repo_label = DOCUMENTATION_PROJECT
    branch = "main"

    if provider_kind == "gitlab":
        if not provider.base_url:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="GitLab base URL not configured",
            )
        # Get saved project ID to ensure we use the same Documentation repo
        saved_project_id = await _get_saved_doc_project_id(db, workspace_uuid)
        
        project = await _fetch_gitlab_project(
            provider.base_url, provider.token, DOCUMENTATION_PROJECT,
            saved_project_id=saved_project_id
        )
        project_id = int(project["id"])
        
        # Save project ID if it's new or different
        if saved_project_id != project_id:
            await _save_doc_project_id(db, workspace_uuid, project_id)
        
        branch = project.get("default_branch") or "main"
        tree = await _fetch_gitlab_tree(provider.base_url, provider.token, project_id, branch)
        for item in tree:
            path = item.get("path")
            if not path or not path.endswith(".txt"):
                continue
            files.append({"path": path, "sha": item.get("id")})
        repo_label = project.get("name") or DOCUMENTATION_PROJECT

        async def get_content(p: str) -> str:
            return await _fetch_gitlab_file_content(
                provider.base_url, provider.token, project_id, branch, p
            )

    elif provider_kind == "github":
        # Find Documentation repo among user accessible repos
        headers = {
            "Authorization": f"token {provider.token}",
            "Accept": "application/vnd.github+json",
        }
        repos_url = f"{github_base_url.rstrip('/')}/user/repos"
        repo_full_name: str | None = None
        default_branch: str | None = None

        async with httpx.AsyncClient(timeout=httpx.Timeout(60.0)) as client:
            page = 1
            while True:
                resp = await client.get(
                    repos_url, headers=headers, params={"per_page": 100, "page": page}
                )
                if resp.status_code >= 400:
                    raise HTTPException(
                        status_code=status.HTTP_502_BAD_GATEWAY,
                        detail=f"GitHub repos error: {resp.text}",
                    )
                batch = resp.json() or []
                if not batch:
                    break
                for repo in batch:
                    if repo.get("name") == DOCUMENTATION_PROJECT:
                        repo_full_name = repo.get("full_name")
                        default_branch = repo.get("default_branch")
                        break
                if repo_full_name:
                    break
                if len(batch) < 100:
                    break
                page += 1

        if not repo_full_name:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=(
                    f"Documentation repository '{DOCUMENTATION_PROJECT}' not found in GitHub"
                ),
            )

        branch = default_branch or "main"
        tree = await _fetch_github_repo_tree(
            github_base_url, provider.token, repo_full_name, branch
        )
        for item in tree:
            path = item.get("path")
            if not path or not path.endswith(".txt"):
                continue
            files.append({"path": path, "sha": item.get("sha")})
        repo_label = repo_full_name

        async def get_content(p: str) -> str:
            return await _fetch_github_file_content(
                github_base_url, provider.token, repo_full_name, branch, p
            )

    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported git provider",
        )

    # Existing embeddings for workspace
    result = await db.execute(
        select(DocumentationEmbedding.file_path, DocumentationEmbedding.file_sha).where(
            DocumentationEmbedding.workspace_id == workspace_uuid
        )
    )
    existing = result.all()
    existing_map = {row.file_path: row.file_sha for row in existing}

    ai_client = AIClient(db)

    total_files = len(files)
    total_chunks = 0
    indexed = 0
    updated = 0
    skipped = 0
    errors = 0
    current_paths: set[str] = set()

    for file_item in files:
        relative_path = file_item["path"]
        provider_sha = (file_item.get("sha") or "")
        try:
            content = await get_content(relative_path)
        except HTTPException as exc:
            logger.warning(
                "Failed to fetch %s from %s: %s", relative_path, repo_label, exc.detail
            )
            errors += 1
            continue

        if not content:
            # still track it as current so old chunks are not deleted unexpectedly
            file_sha = provider_sha or _calculate_sha("")
            chunks = [""]
        else:
            file_sha = provider_sha or _calculate_sha(content)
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

    logger.info(
        "Indexing complete: indexed=%d, updated=%d, skipped=%d, deleted=%d, errors=%d",
        indexed, updated, skipped, deleted, errors
    )

    return EdgeIndexDocumentationResponse(
        success=True,
        summary={
            "repo": repo_label,
            "branch": branch,
            "total_files": total_files,
            "total_chunks": total_chunks,
            "indexed": indexed,
            "updated": updated,
            "skipped": skipped,
            "deleted": deleted,
            "errors": errors,
        },
    )
