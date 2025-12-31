from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.routers.edge_summarize_daily_work import run_summarize_daily_work
from app.core.deps import get_db, require_cron_secret
from app.db.models.workspace import Workspace
from app.db.models.workspace_secret import WorkspaceSecret
from app.schemas.edge_daily_summary_scheduler import (
    EdgeDailySummarySchedulerResponse,
    EdgeDailySummarySchedulerResult,
)

router = APIRouter(prefix="/edge", tags=["edge-cron"])


async def _has_git_secrets(db: AsyncSession, workspace_id: str) -> bool:
    result = await db.execute(
        select(WorkspaceSecret.secret_key)
        .where(WorkspaceSecret.workspace_id == workspace_id)
        .where(
            WorkspaceSecret.secret_key.in_(
                ["GITLAB_TOKEN", "GITHUB_TOKEN", "GITLAB_KEY", "GITHUB_KEY"]
            )
        )
        .limit(1)
    )
    return bool(result.scalars().first())


@router.post(
    "/daily-summary-scheduler",
    response_model=EdgeDailySummarySchedulerResponse,
)
async def daily_summary_scheduler(
    request: Request,
    db: AsyncSession = Depends(get_db),
    _: None = Depends(require_cron_secret),
) -> EdgeDailySummarySchedulerResponse:
    target_date = datetime.now(timezone.utc).date().isoformat()

    workspace_id_filter = request.headers.get("x-workspace-id")

    if workspace_id_filter:
        workspaces = [await db.get(Workspace, workspace_id_filter)]
        workspaces = [ws for ws in workspaces if ws]
    else:
        result = await db.execute(select(Workspace).where(Workspace.is_active.is_(True)))
        workspaces = result.scalars().all()

    results: list[EdgeDailySummarySchedulerResult] = []

    for workspace in workspaces:
        if not await _has_git_secrets(db, str(workspace.id)):
            results.append(
                EdgeDailySummarySchedulerResult(
                    workspace_id=str(workspace.id),
                    workspace_name=workspace.name,
                    status="skipped",
                    error="No Git provider configured",
                )
            )
            continue

        try:
            await run_summarize_daily_work(
                db=db,
                workspace_id=str(workspace.id),
                date=target_date,
                force=True,
            )
            results.append(
                EdgeDailySummarySchedulerResult(
                    workspace_id=str(workspace.id),
                    workspace_name=workspace.name,
                    status="success",
                )
            )
        except Exception as exc:  # noqa: BLE001
            results.append(
                EdgeDailySummarySchedulerResult(
                    workspace_id=str(workspace.id),
                    workspace_name=workspace.name,
                    status="error",
                    error=str(exc),
                )
            )

    return EdgeDailySummarySchedulerResponse(
        success=True,
        data={
            "message": "Daily Summary Scheduler completed",
            "date": target_date,
            "total_workspaces": len(workspaces),
            "results": [r.model_dump() for r in results],
        },
    )
