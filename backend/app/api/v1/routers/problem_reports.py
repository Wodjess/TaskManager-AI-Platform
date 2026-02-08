from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_current_user, get_db
from app.db.models.app_role import AppRole
from app.db.models.problem_report import ProblemReport
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.problem_report import (
    ProblemReportListResponse,
    ResolveProblemReportRequest,
)
from app.services.problem_reports import list_open_reports, resolve_problem_report

router = APIRouter(prefix="/problem-reports", tags=["problem-reports"])


@router.get("/open", response_model=ProblemReportListResponse)
async def list_open_problem_reports(
    workspace_id: str = Query(...),
    current_user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    if not current_user.is_super_admin:
        membership = await WorkspaceMember.fetch_member(db, current_user.id, workspace_id)
        if not membership or membership.role not in {AppRole.ADMIN}:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Workspace admin required",
            )

    admin_id = current_user.id
    reports = await list_open_reports(
        db=db,
        workspace_id=workspace_id,
        admin_id=admin_id,
    )
    return {"reports": reports}


@router.post("/resolve")
async def resolve_problem_report_endpoint(
    payload: ResolveProblemReportRequest,
    current_user=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    try:
        report_uuid = uuid.UUID(payload.report_id)
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid report_id"
        )

    report = await db.get(ProblemReport, report_uuid)
    if not report:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Report not found")

    workspace_id = str(report.workspace_id)

    if not current_user.is_super_admin:
        membership = await WorkspaceMember.fetch_member(db, current_user.id, workspace_id)
        if not membership or membership.role not in {AppRole.ADMIN}:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Workspace admin required",
            )
        if report.assigned_admin_id != current_user.id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only assigned admin can resolve this report",
            )

    resolved = await resolve_problem_report(
        db=db,
        report_id=payload.report_id,
        resolver_id=current_user.id,
        resolution_note=payload.resolution_note,
    )
    if not resolved:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Report not found")

    return {"status": "resolved"}
