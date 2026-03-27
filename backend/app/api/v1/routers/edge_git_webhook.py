"""Webhook endpoint for GitLab / GitHub push events.

Receives push webhooks, validates the secret token, and stores each commit
SHA together with a server-side ``pushed_at`` timestamp in the
``git_push_events`` table.  These trusted timestamps are later used by the
Auto-Time estimation instead of the easily-forged ``authored_date``.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from pydantic import BaseModel, Field

from app.core.deps import get_db
from app.db.models.git_push_event import GitPushEvent
from app.db.models.workspace_secret import WorkspaceSecret
from app.services.git_providers import GitProviderService

router = APIRouter(prefix="/edge", tags=["edge-git-webhook"])
logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

async def _get_webhook_secret(db: AsyncSession, workspace_id: str, key: str) -> str | None:
    result = await db.execute(
        select(WorkspaceSecret.secret_value).where(
            WorkspaceSecret.workspace_id == workspace_id,
            WorkspaceSecret.secret_key == key,
        )
    )
    row = result.scalar_one_or_none()
    return row


def _verify_gitlab_token(request: Request, expected: str) -> bool:
    """GitLab sends the secret in the ``X-Gitlab-Token`` header."""
    token = request.headers.get("X-Gitlab-Token") or ""
    return hmac.compare_digest(token, expected)


def _verify_github_signature(body: bytes, secret: str, request: Request) -> bool:
    """GitHub signs the payload with HMAC-SHA256 in ``X-Hub-Signature-256``."""
    header = request.headers.get("X-Hub-Signature-256") or ""
    if not header.startswith("sha256="):
        return False
    expected = hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(header.removeprefix("sha256="), expected)


def _resolve_workspace_id(request: Request) -> str:
    """Workspace ID must be passed as a query parameter on the webhook URL.

    Example webhook URL configured in GitLab/GitHub:
        https://api.example.com/api/v1/edge/git-webhook?workspace_id=<uuid>
    """
    ws = request.query_params.get("workspace_id")
    if not ws:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="workspace_id query parameter is required",
        )
    try:
        uuid.UUID(ws)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid workspace_id",
        ) from exc
    return ws


# ---------------------------------------------------------------------------
# Endpoint
# ---------------------------------------------------------------------------

@router.post("/git-webhook")
async def git_webhook(
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Receive push events from GitLab or GitHub.

    The webhook URL should include ``?workspace_id=<uuid>`` so we know which
    workspace owns the repos.  The webhook secret must be stored in
    ``workspace_secrets`` as ``GITLAB_WEBHOOK_SECRET`` or
    ``GITHUB_WEBHOOK_SECRET``.
    """
    workspace_id = _resolve_workspace_id(request)
    body = await request.body()
    payload = await request.json()

    # Determine provider by inspecting headers
    is_gitlab = bool(request.headers.get("X-Gitlab-Event"))
    is_github = bool(request.headers.get("X-GitHub-Event"))

    if not is_gitlab and not is_github:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported webhook provider",
        )

    # --- Validate webhook secret -------------------------------------------
    if is_gitlab:
        secret = await _get_webhook_secret(db, workspace_id, "GITLAB_WEBHOOK_SECRET")
        if not secret:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="GITLAB_WEBHOOK_SECRET not configured for workspace",
            )
        if not _verify_gitlab_token(request, secret):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Invalid webhook token",
            )
        event_type = request.headers.get("X-Gitlab-Event", "")
    else:
        secret = await _get_webhook_secret(db, workspace_id, "GITHUB_WEBHOOK_SECRET")
        if not secret:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="GITHUB_WEBHOOK_SECRET not configured for workspace",
            )
        if not _verify_github_signature(body, secret, request):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Invalid webhook signature",
            )
        event_type = request.headers.get("X-GitHub-Event", "")

    # Only process push events
    if is_gitlab and event_type != "Push Hook":
        return {"status": "ignored", "event": event_type}
    if is_github and event_type != "push":
        return {"status": "ignored", "event": event_type}

    # --- Extract commits and store push events -----------------------------
    now = datetime.now(timezone.utc)
    stored = 0

    if is_gitlab:
        commits = payload.get("commits") or []
        repo_name = (payload.get("project") or {}).get("name") or ""
        branch = (payload.get("ref") or "").removeprefix("refs/heads/")
        for commit in commits:
            sha = commit.get("id") or ""
            if not sha:
                continue
            author = commit.get("author") or {}
            db.add(
                GitPushEvent(
                    workspace_id=uuid.UUID(workspace_id),
                    provider="gitlab",
                    repo_name=repo_name,
                    branch=branch,
                    commit_sha=sha,
                    author_name=author.get("name"),
                    author_email=author.get("email"),
                    pushed_at=now,
                )
            )
            stored += 1
    else:  # GitHub
        commits = payload.get("commits") or []
        repo_name = (payload.get("repository") or {}).get("name") or ""
        branch = (payload.get("ref") or "").removeprefix("refs/heads/")
        for commit in commits:
            sha = commit.get("id") or ""
            if not sha:
                continue
            author = commit.get("author") or {}
            db.add(
                GitPushEvent(
                    workspace_id=uuid.UUID(workspace_id),
                    provider="github",
                    repo_name=repo_name,
                    branch=branch,
                    commit_sha=sha,
                    author_name=author.get("name"),
                    author_email=author.get("email"),
                    pushed_at=now,
                )
            )
            stored += 1

    await db.commit()
    logger.info(
        "Webhook: stored %d push events for workspace %s (%s/%s)",
        stored, workspace_id, repo_name, branch,
    )
    return {"status": "ok", "stored_commits": stored}


# ---------------------------------------------------------------------------
# Auto-setup webhooks
# ---------------------------------------------------------------------------

class SetupWebhooksRequest(BaseModel):
    workspace_id: str = Field(..., alias="workspaceId")

    class Config:
        populate_by_name = True


@router.post("/setup-git-webhooks")
async def setup_git_webhooks(
    payload: SetupWebhooksRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Auto-register push webhooks on all repos for a workspace.

    Requires Bearer token auth.  Creates a webhook secret in
    workspace_secrets if one doesn't exist, then registers a push webhook
    on every repository visible to the stored Git token.
    """
    from app.core.security import decode_token

    auth_header = request.headers.get("Authorization") or ""
    if not auth_header.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Unauthorized")
    token = auth_header.removeprefix("Bearer ").strip()
    try:
        token_payload = decode_token(token)
    except Exception as exc:
        raise HTTPException(status_code=401, detail="Invalid token") from exc

    token_workspace_id = token_payload.get("workspace_id")
    workspace_id = token_workspace_id or payload.workspace_id
    if token_workspace_id and payload.workspace_id and token_workspace_id != payload.workspace_id:
        raise HTTPException(status_code=400, detail="Workspace mismatch")

    # Build the webhook callback URL
    from app.core.config import settings
    base = settings.app_base_url.rstrip("/")
    webhook_url = f"{base}/api/v1/edge/git-webhook?workspace_id={workspace_id}"

    git_service = GitProviderService(db)
    results = await git_service.setup_webhooks(workspace_id, webhook_url)

    created = sum(1 for r in results if r["status"] == "created")
    existing = sum(1 for r in results if r["status"] == "already_exists")
    errors = sum(1 for r in results if r["status"] == "error")

    return {
        "status": "ok",
        "webhook_url": webhook_url,
        "total_repos": len(results),
        "created": created,
        "already_exists": existing,
        "errors": errors,
        "details": results,
    }
