from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.routers.edge_estimate_commit_hours import run_estimate_commit_hours
from app.core.deps import get_db, require_cron_secret
from app.db.models.workspace import Workspace
from app.db.models.workspace_secret import WorkspaceSecret

router = APIRouter(prefix="/edge", tags=["edge-cron"])


def _has_git_secrets(secrets: dict[str, str]) -> bool:
    # Git provider secrets can be stored under both new and legacy keys.
    return bool(
        secrets.get("GITLAB_TOKEN")
        or secrets.get("GITLAB_KEY")
        or secrets.get("GITHUB_TOKEN")
        or secrets.get("GITHUB_KEY")
    )


async def _load_workspace_secrets(db: AsyncSession, workspace_id: str) -> dict[str, str]:
    result = await db.execute(
        select(WorkspaceSecret).where(WorkspaceSecret.workspace_id == workspace_id)
    )
    return {row.secret_key: row.secret_value for row in result.scalars().all()}


@router.post("/auto-time-scheduler")
async def auto_time_scheduler(
    request: Request,
    db: AsyncSession = Depends(get_db),
    _: None = Depends(require_cron_secret),
) -> dict:
    """Cron endpoint that triggers `estimate-commit-hours` for workspaces.

    Matches the behaviour of the former Supabase Edge Function `auto-time-scheduler`.
    """

    target_date = datetime.now(timezone.utc).date().isoformat()
    workspace_id_filter = request.headers.get("x-workspace-id")

    if workspace_id_filter:
        workspaces = [await db.get(Workspace, workspace_id_filter)]
        workspaces = [ws for ws in workspaces if ws]
    else:
        result = await db.execute(select(Workspace).where(Workspace.is_active.is_(True)))
        workspaces = result.scalars().all()

    results: list[dict] = []
    processed = 0

    for workspace in workspaces:
        secrets = await _load_workspace_secrets(db, str(workspace.id))
        if not _has_git_secrets(secrets):
            results.append(
                {
                    "workspace_id": str(workspace.id),
                    "workspace_name": workspace.name,
                    "status": "skipped",
                    "error": "No Git provider configured",
                }
            )
            continue

        try:
            await run_estimate_commit_hours(
                db,
                workspace_id=str(workspace.id),
                target_date=target_date,
            )
            processed += 1
            results.append(
                {
                    "workspace_id": str(workspace.id),
                    "workspace_name": workspace.name,
                    "status": "success",
                }
            )
        except Exception as exc:  # noqa: BLE001
            results.append(
                {
                    "workspace_id": str(workspace.id),
                    "workspace_name": workspace.name,
                    "status": "error",
                    "error": str(exc),
                }
            )

    return {
        "message": "Auto Time Scheduler completed",
        "date": target_date,
        "total_workspaces": len(workspaces),
        "processed_workspaces": processed,
        "results": results,
    }
