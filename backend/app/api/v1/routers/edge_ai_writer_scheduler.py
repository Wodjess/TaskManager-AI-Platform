from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, require_cron_secret
from app.db.models.ai_writer_setting import AIWriterSetting
from app.db.models.workspace import Workspace
from app.db.models.workspace_secret import WorkspaceSecret
from app.api.v1.routers.edge_update_documentation import run_update_documentation

router = APIRouter(prefix="/edge", tags=["edge-cron"])


def _has_git_secrets(secrets: dict[str, str]) -> bool:
    # BE-CRON-002: support legacy keys used in some workspaces
    return bool(
        secrets.get("GITLAB_TOKEN")
        or secrets.get("GITHUB_TOKEN")
        or secrets.get("GITLAB_KEY")
        or secrets.get("GITHUB_KEY")
    )


async def _load_workspace_secrets(db: AsyncSession, workspace_id: str) -> dict[str, str]:
    result = await db.execute(
        select(WorkspaceSecret).where(WorkspaceSecret.workspace_id == workspace_id)
    )
    return {row.secret_key: row.secret_value for row in result.scalars().all()}


@router.post("/ai-writer-scheduler")
async def ai_writer_scheduler(
    request: Request,
    db: AsyncSession = Depends(get_db),
    _: None = Depends(require_cron_secret),
) -> dict:
    """Cron endpoint that triggers `update-documentation` for eligible workspaces.

    Matches the behaviour of the former Supabase Edge Function `ai-writer-scheduler`.
    """

    workspace_id_filter = request.headers.get("x-workspace-id")

    settings_query = select(AIWriterSetting).where(AIWriterSetting.enabled.is_(True))
    if workspace_id_filter:
        settings_query = settings_query.where(AIWriterSetting.workspace_id == workspace_id_filter)

    settings_result = await db.execute(settings_query)
    settings_rows = settings_result.scalars().all()

    processed = 0
    results: list[dict] = []

    for setting in settings_rows:
        workspace = await db.get(Workspace, setting.workspace_id)
        if not workspace or not workspace.is_active:
            continue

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
            await run_update_documentation(
                db,
                workspace_id=str(workspace.id),
                days=setting.days_period,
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
        "message": "AI Writer Scheduler completed",
        "total_workspaces": len(settings_rows),
        "processed_workspaces": processed,
        "results": results,
    }
