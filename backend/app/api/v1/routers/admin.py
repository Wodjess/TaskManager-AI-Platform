from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, require_super_admin
from app.db.models.ai_model_setting import AIModelSetting
from app.db.models.ai_writer_setting import AIWriterSetting
from app.db.models.daily_summary import DailySummary
from app.db.models.documentation_embedding import DocumentationEmbedding
from app.db.models.documentation_queue import DocumentationQueue
from app.db.models.documentation_update import DocumentationUpdate
from app.db.models.app_role import role_to_api
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.invitation import Invitation
from app.db.models.kpi_setting import KPISetting
from app.db.models.task import Task
from app.db.models.token_usage_log import TokenUsageLog
from app.db.models.user_role import UserRole
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.db.models.workspace_secret import WorkspaceSecret

router = APIRouter(prefix="/admin", tags=["admin"])


@router.get("/workspaces")
async def list_all_workspaces(
    db: AsyncSession = Depends(get_db),
    _current_user=Depends(require_super_admin),
) -> list[dict]:
    result = await db.execute(
        select(
            Workspace,
            func.count(WorkspaceMember.id).label("member_count"),
        )
        .outerjoin(WorkspaceMember, WorkspaceMember.workspace_id == Workspace.id)
        .group_by(Workspace.id)
        .order_by(Workspace.created_at.desc())
    )

    return [
        {
            "id": str(workspace.id),
            "name": workspace.name,
            "description": workspace.description,
            "created_at": workspace.created_at,
            "is_active": workspace.is_active,
            "member_count": member_count or 0,
        }
        for workspace, member_count in result.all()
    ]


@router.delete("/workspaces/{workspace_id}")
async def delete_workspace(
    workspace_id: str,
    db: AsyncSession = Depends(get_db),
    _current_user=Depends(require_super_admin),
) -> dict:
    try:
        workspace_uuid = uuid.UUID(workspace_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid workspace ID"
        ) from exc

    workspace = await db.get(Workspace, workspace_uuid)
    if not workspace:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found")

    members_result = await db.execute(
        select(WorkspaceMember.user_id).where(WorkspaceMember.workspace_id == workspace_uuid)
    )
    member_ids = [row[0] for row in members_result.fetchall()]

    await db.execute(delete(Invitation).where(Invitation.workspace_id == workspace_uuid))
    await db.execute(delete(TokenUsageLog).where(TokenUsageLog.workspace_id == workspace_uuid))
    await db.execute(
        delete(DocumentationQueue).where(DocumentationQueue.workspace_id == workspace_uuid)
    )
    await db.execute(
        delete(DocumentationUpdate).where(DocumentationUpdate.workspace_id == workspace_uuid)
    )
    await db.execute(
        delete(DocumentationEmbedding).where(
            DocumentationEmbedding.workspace_id == workspace_uuid
        )
    )
    await db.execute(delete(DailySummary).where(DailySummary.workspace_id == workspace_uuid))
    await db.execute(delete(Task).where(Task.workspace_id == workspace_uuid))
    await db.execute(
        delete(AIModelSetting).where(AIModelSetting.workspace_id == workspace_uuid)
    )
    await db.execute(
        delete(AIWriterSetting).where(AIWriterSetting.workspace_id == workspace_uuid)
    )
    await db.execute(delete(KPISetting).where(KPISetting.workspace_id == workspace_uuid))
    await db.execute(
        delete(WorkspaceSecret).where(WorkspaceSecret.workspace_id == workspace_uuid)
    )
    await db.execute(
        delete(WorkspaceMember).where(WorkspaceMember.workspace_id == workspace_uuid)
    )
    await db.execute(delete(UserRole).where(UserRole.workspace_id == workspace_uuid))
    await db.execute(delete(Workspace).where(Workspace.id == workspace_uuid))

    if member_ids:
        await db.execute(
            update(AuthCredentials)
            .where(
                AuthCredentials.id.in_(member_ids),
                AuthCredentials.is_super_admin.is_(False),
            )
            .values(is_active=False)
        )

    await db.commit()
    return {"status": "deleted", "workspace_id": workspace_id}


@router.get("/invitations")
async def list_invitations(
    db: AsyncSession = Depends(get_db),
    _current_user=Depends(require_super_admin),
) -> list[dict]:
    result = await db.execute(
        select(Invitation, Workspace)
        .outerjoin(Workspace, Workspace.id == Invitation.workspace_id)
        .order_by(Invitation.created_at.desc())
    )

    invitations = []
    for invitation, workspace in result.all():
        invitations.append(
            {
                "id": str(invitation.id),
                "email": invitation.email,
                "workspace_id": str(invitation.workspace_id),
                "role": role_to_api(invitation.role),
                "created_at": invitation.created_at,
                "expires_at": invitation.expires_at,
                "email_confirmed_at": invitation.email_confirmed_at,
                "used_at": invitation.used_at,
                "workspace": {"name": workspace.name} if workspace else None,
            }
        )
    return invitations


@router.delete("/invitations/{invitation_id}")
async def delete_invitation(
    invitation_id: str,
    db: AsyncSession = Depends(get_db),
    _current_user=Depends(require_super_admin),
) -> dict:
    try:
        invitation_uuid = uuid.UUID(invitation_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid invitation ID"
        ) from exc

    result = await db.execute(delete(Invitation).where(Invitation.id == invitation_uuid))
    if result.rowcount == 0:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Invitation not found")

    await db.commit()
    return {"status": "deleted"}
