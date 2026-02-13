from __future__ import annotations

from datetime import datetime, timedelta, timezone
import uuid

from fastapi import HTTPException, status
from sqlalchemy import delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.app_role import AppRole
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.invitation import Invitation
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.services.invitation_email import generate_invitation_token, send_invitation_email
from app.utils.email import normalize_email


async def create_invitation_and_send(
    db: AsyncSession,
    *,
    email: str,
    workspace: Workspace,
    role: AppRole,
    invited_by: uuid.UUID,
) -> str:
    email = normalize_email(email)
    existing_user = await db.execute(
        select(AuthCredentials).where(func.lower(AuthCredentials.email) == email)
    )
    user = existing_user.scalars().first()
    if user:
        existing_membership = await db.execute(
            select(WorkspaceMember).where(WorkspaceMember.user_id == user.id)
        )
        if existing_membership.scalars().first():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="User already belongs to a workspace",
            )

    now = datetime.now(timezone.utc)
    existing_invite = await db.execute(
        select(Invitation).where(
            func.lower(Invitation.email) == email,
            Invitation.workspace_id == workspace.id,
            Invitation.used_at.is_(None),
            or_(Invitation.expires_at.is_(None), Invitation.expires_at > now),
        )
    )
    if existing_invite.scalars().first():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invitation already sent for this workspace",
        )

    token, token_hash = generate_invitation_token()
    invitation = Invitation(
        email=email,
        workspace_id=workspace.id,
        role=role,
        invited_by=invited_by,
        expires_at=now + timedelta(days=30),
        confirm_token_hash=token_hash,
    )
    db.add(invitation)
    await db.commit()

    try:
        await send_invitation_email(email, workspace.name, token)
    except Exception:
        await db.execute(delete(Invitation).where(Invitation.id == invitation.id))
        await db.commit()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to send invitation email",
        )

    return str(invitation.id)
