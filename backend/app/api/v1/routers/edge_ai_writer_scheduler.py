from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.routers.edge_estimate_commit_hours import _get_cron_secret_value
from app.api.v1.routers.edge_update_documentation import run_update_documentation
from app.core.deps import get_db
from app.db.models.ai_writer_setting import AIWriterSetting
from app.db.models.workspace import Workspace
from app.db.models.workspace_secret import WorkspaceSecret
from app.schemas.edge_ai_writer_scheduler import (
    EdgeAIWriterSchedulerResponse,
    EdgeAIWriterSchedulerResult,
)

router = APIRouter(prefix="/edge", tags=["edge-documentation"])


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
                ["GITLAB_TOKEN", "GITHUB_TOKEN"]
            )
        )
        .limit(1)
    )
    return result.first() is not None


@router.post(
    "/ai-writer-scheduler",
    response_model=EdgeAIWriterSchedulerResponse,
)
async def ai_writer_scheduler(
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeAIWriterSchedulerResponse:
    await _validate_cron_secret(request, db)

    result = await db.execute(
        select(AIWriterSetting, Workspace)
        .join(Workspace, Workspace.id == AIWriterSetting.workspace_id)
        .where(AIWriterSetting.enabled.is_(True))
        .where(Workspace.is_active.is_(True))
    )
    settings = result.all()

    results: list[EdgeAIWriterSchedulerResult] = []
    success_count = 0
    error_count = 0
    skipped_count = 0

    for setting, workspace in settings:
        workspace_id = str(workspace.id)
        if not await _has_git_secrets(db, workspace_id):
            results.append(
                EdgeAIWriterSchedulerResult(
                    workspace_id=workspace_id,
                    workspace_name=workspace.name,
                    status="skipped",
                    error="No Git provider configured",
                )
            )
            skipped_count += 1
            continue
        try:
            await run_update_documentation(
                db=db,
                workspace_id=workspace_id,
                days=setting.days_period,
                target_date=None,
            )
        except HTTPException as exc:
            results.append(
                EdgeAIWriterSchedulerResult(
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
                EdgeAIWriterSchedulerResult(
                    workspace_id=workspace_id,
                    workspace_name=workspace.name,
                    status="error",
                    error=str(exc),
                )
            )
            error_count += 1
            continue

        results.append(
            EdgeAIWriterSchedulerResult(
                workspace_id=workspace_id,
                workspace_name=workspace.name,
                status="success",
            )
        )
        success_count += 1

    return EdgeAIWriterSchedulerResponse(
        success=True,
        total_workspaces=len(settings),
        success_count=success_count,
        error_count=error_count,
        skipped_count=skipped_count,
        results=results,
    )
