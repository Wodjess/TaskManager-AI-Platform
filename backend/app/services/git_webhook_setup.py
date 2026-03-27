"""Automatic webhook registration for push events.

Called on application startup and when Git tokens are saved.
"""

from __future__ import annotations

import logging

from sqlalchemy import select

from app.core.config import settings
from app.db.models.workspace import Workspace
from app.db.models.workspace_secret import WorkspaceSecret
from app.db.session import SessionLocal
from app.services.git_providers import GitProviderService

logger = logging.getLogger(__name__)

GIT_TOKEN_KEYS = {"GITLAB_TOKEN", "GITLAB_KEY", "GITHUB_TOKEN", "GITHUB_KEY"}


def _has_git_secrets(secrets: dict[str, str]) -> bool:
    return any(secrets.get(k) for k in GIT_TOKEN_KEYS)


def _build_webhook_url(workspace_id: str) -> str:
    base = settings.app_base_url.rstrip("/")
    return f"{base}/api/v1/edge/git-webhook?workspace_id={workspace_id}"


async def setup_webhooks_for_workspace(workspace_id: str) -> None:
    """Register push webhooks on all repos for a single workspace.

    Silently skips if no Git tokens are configured.
    """
    try:
        async with SessionLocal() as db:
            result = await db.execute(
                select(WorkspaceSecret).where(
                    WorkspaceSecret.workspace_id == workspace_id
                )
            )
            secrets = {
                row.secret_key: row.secret_value
                for row in result.scalars().all()
            }
            if not _has_git_secrets(secrets):
                return

            webhook_url = _build_webhook_url(workspace_id)
            git_service = GitProviderService(db)
            results = await git_service.setup_webhooks(workspace_id, webhook_url)

            created = sum(1 for r in results if r["status"] == "created")
            existing = sum(1 for r in results if r["status"] == "already_exists")
            errors = sum(1 for r in results if r["status"] == "error")
            logger.info(
                "Webhooks for workspace %s: %d created, %d existed, %d errors",
                workspace_id, created, existing, errors,
            )
    except Exception:
        logger.exception("Failed to setup webhooks for workspace %s", workspace_id)


async def setup_webhooks_for_all_workspaces() -> None:
    """Register push webhooks for all active workspaces on app startup.

    Runs as a background task so it doesn't block application startup.
    """
    logger.info("Starting automatic webhook registration for all workspaces...")
    try:
        async with SessionLocal() as db:
            result = await db.execute(
                select(Workspace.id).where(Workspace.is_active.is_(True))
            )
            workspace_ids = [str(ws_id) for ws_id in result.scalars().all()]

        for workspace_id in workspace_ids:
            await setup_webhooks_for_workspace(workspace_id)

        logger.info(
            "Automatic webhook registration complete for %d workspace(s)",
            len(workspace_ids),
        )
    except Exception:
        logger.exception("Failed to run automatic webhook registration")
