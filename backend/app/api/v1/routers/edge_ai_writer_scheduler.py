from __future__ import annotations

from datetime import datetime, timezone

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


def _should_run(setting: AIWriterSetting) -> tuple[bool, str]:
    """Check if enough calendar days have passed since last run.
    
    Returns (should_run, reason).
    Uses calendar days (date comparison) instead of timedelta.days to avoid
    issues with same-day re-runs when cron triggers at 23:30.
    """
    if not setting.last_run_at:
        return True, "First run (no previous execution)"
    
    now = datetime.now(timezone.utc)
    # Use calendar days by comparing dates, not timedelta
    last_run_date = setting.last_run_at.date()
    current_date = now.date()
    days_since_last_run = (current_date - last_run_date).days
    
    if days_since_last_run < setting.days_period:
        return False, f"Last run {days_since_last_run} day(s) ago, waiting for {setting.days_period}-day interval"
    
    return True, f"{days_since_last_run} day(s) since last run, interval of {setting.days_period} reached"


@router.post("/ai-writer-scheduler")
async def ai_writer_scheduler(
    request: Request,
    db: AsyncSession = Depends(get_db),
    _: None = Depends(require_cron_secret),
) -> dict:
    """Cron endpoint that triggers `update-documentation` for eligible workspaces.

    Matches the behaviour of the former Supabase Edge Function `ai-writer-scheduler`.
    Respects days_period setting - only runs if enough days have passed since last_run_at.
    """

    workspace_id_filter = request.headers.get("x-workspace-id")

    settings_query = select(AIWriterSetting).where(AIWriterSetting.enabled.is_(True))
    if workspace_id_filter:
        settings_query = settings_query.where(AIWriterSetting.workspace_id == workspace_id_filter)

    settings_result = await db.execute(settings_query)
    settings_rows = settings_result.scalars().all()

    processed = 0
    skipped_interval = 0
    results: list[dict] = []

    for setting in settings_rows:
        workspace = await db.get(Workspace, setting.workspace_id)
        if not workspace or not workspace.is_active:
            continue

        # Check if enough days have passed since last run
        should_run, reason = _should_run(setting)
        if not should_run:
            skipped_interval += 1
            results.append(
                {
                    "workspace_id": str(workspace.id),
                    "workspace_name": workspace.name,
                    "status": "skipped",
                    "reason": reason,
                }
            )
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
            
            # Update last_run_at after successful execution
            setting.last_run_at = datetime.now(timezone.utc)
            await db.commit()
            
            processed += 1
            results.append(
                {
                    "workspace_id": str(workspace.id),
                    "workspace_name": workspace.name,
                    "status": "success",
                    "reason": reason,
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
        "skipped_interval": skipped_interval,
        "results": results,
    }
