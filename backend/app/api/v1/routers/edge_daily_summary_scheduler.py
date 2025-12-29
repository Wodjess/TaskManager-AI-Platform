from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.routers.edge_estimate_commit_hours import _get_cron_secret_value
from app.api.v1.routers.edge_summarize_daily_work import run_summarize_daily_work
from app.core.deps import get_db
from app.db.models.workspace import Workspace
from app.db.models.workspace_secret import WorkspaceSecret
from app.schemas.edge_daily_summary_scheduler import (
    EdgeDailySummarySchedulerResponse,
    EdgeDailySummarySchedulerResult,
)

router = APIRouter(prefix="/edge", tags=["edge-ai"])


async def _validate_cron_secret(request: Request, db: AsyncSession) -> None:
    cron_secret = request.headers.get("x-cron-secret")
    expected_secret = await _get_cron_secret_value(db)
    if not cron_secret or not expected_secret or cron_secret != expected_secret:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized"
        )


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
    return result.first() is not None


@router.post(
    "/daily-summary-scheduler",
    response_model=EdgeDailySummarySchedulerResponse,
)
async def daily_summary_scheduler(
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeDailySummarySchedulerResponse:
    await _validate_cron_secret(request, db)

    target_date = datetime.now(timezone.utc).date().isoformat()
    result = await db.execute(
        select(Workspace).where(Workspace.is_active.is_(True))
    )
    workspaces = result.scalars().all()

    results: list[EdgeDailySummarySchedulerResult] = []
    success_count = 0
    error_count = 0
    skipped_count = 0

    for workspace in workspaces:
        workspace_id = str(workspace.id)
        if not await _has_git_secrets(db, workspace_id):
            results.append(
                EdgeDailySummarySchedulerResult(
                    workspace_id=workspace_id,
                    workspace_name=workspace.name,
                    status="skipped",
                    error="No Git provider configured",
                )
            )
            skipped_count += 1
            continue
        try:
            await run_summarize_daily_work(
                db=db,
                workspace_id=workspace_id,
                target_date=target_date,
                force=True,
            )
        except HTTPException as exc:
            results.append(
                EdgeDailySummarySchedulerResult(
                    workspace_id=workspace_id,
                    workspace_name=workspace.name,
                    status="error",
                    error=str(exc.detail),
                )
            )
            error_count += 1
            continue
        except Exception as exc:
            results.append(
                EdgeDailySummarySchedulerResult(
                    workspace_id=workspace_id,
                    workspace_name=workspace.name,
                    status="error",
                    error=str(exc),
                )
            )
            error_count += 1
            continue

        results.append(
            EdgeDailySummarySchedulerResult(
                workspace_id=workspace_id,
                workspace_name=workspace.name,
                status="success",
            )
        )
        success_count += 1

    return EdgeDailySummarySchedulerResponse(
        success=True,
        date=target_date,
        total_workspaces=len(workspaces),
        success_count=success_count,
        error_count=error_count,
        skipped_count=skipped_count,
        results=results,
    )
