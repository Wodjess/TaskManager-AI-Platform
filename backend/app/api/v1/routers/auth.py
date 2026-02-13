from datetime import datetime, timezone
import hashlib
import hmac
import json
import os
import time
from urllib.parse import parse_qsl

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.deps import get_db, get_current_user, require_super_admin
from app.core.security import (
    create_access_token,
    create_refresh_token,
    decode_token,
    hash_password,
    verify_password,
)
from app.db.models.app_role import AppRole, parse_app_role, role_to_api
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.invitation import Invitation
from app.db.models.profile import Profile
from app.db.models.telegram_user import TelegramUser
from app.db.models.user_role import UserRole
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.auth import (
    InvitationCreateRequest,
    InvitationCheckRequest,
    InvitationCheckResponse,
    InvitationConfirmRequest,
    InvitationConfirmResponse,
    InvitationEligibilityResponse,
    LoginRequest,
    TelegramWebAppLoginRequest,
    RefreshRequest,
    RegisterRequest,
    TokenPair,
    WorkspaceCreateRequest,
)
from app.services.ai_model_defaults import build_default_ai_model_settings
from app.services.invitation_email import hash_invitation_token
from app.utils.email import normalize_email
from app.services.invitations import create_invitation_and_send

router = APIRouter(prefix="/auth", tags=["auth"])

ADMIN_ROLES = {AppRole.ADMIN}
TELEGRAM_WEBAPP_MAX_AGE_SECONDS = 24 * 60 * 60


async def _get_user_workspace_id(db: AsyncSession, user_id: str) -> str | None:
    result = await db.execute(
        select(WorkspaceMember).where(WorkspaceMember.user_id == user_id)
    )
    membership = result.scalars().first()
    return str(membership.workspace_id) if membership else None


def _parse_telegram_init_data(init_data: str) -> dict[str, str]:
    pairs = parse_qsl(init_data, keep_blank_values=True)
    return {key: value for key, value in pairs}


def _build_telegram_data_check_string(values: dict[str, str]) -> str:
    pairs = [(key, value) for key, value in values.items() if key != "hash"]
    pairs.sort(key=lambda item: item[0])
    return "\n".join(f"{key}={value}" for key, value in pairs)


def _verify_telegram_webapp_data(init_data: str, bot_token: str) -> dict[str, str]:
    values = _parse_telegram_init_data(init_data)
    received_hash = values.get("hash")
    if not received_hash:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Missing hash")

    data_check_string = _build_telegram_data_check_string(values)
    secret_key = hmac.new(
        b"WebAppData", bot_token.encode("utf-8"), hashlib.sha256
    ).digest()
    computed_hash = hmac.new(
        secret_key, data_check_string.encode("utf-8"), hashlib.sha256
    ).hexdigest()

    if not hmac.compare_digest(computed_hash, received_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid Telegram data")

    auth_date = values.get("auth_date")
    if auth_date:
        try:
            auth_ts = int(auth_date)
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid auth_date"
            ) from exc
        if time.time() - auth_ts > TELEGRAM_WEBAPP_MAX_AGE_SECONDS:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Auth data expired")

    return values


@router.post("/login", response_model=TokenPair)
async def login(payload: LoginRequest, db: AsyncSession = Depends(get_db)) -> TokenPair:
    email = normalize_email(payload.email)
    result = await db.execute(
        select(AuthCredentials).where(func.lower(AuthCredentials.email) == email)
    )
    user = result.scalars().first()
    if not user or not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid login")
    if not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid login")
    role = await UserRole.fetch_primary_role(db, user.id)
    workspace_id = await _get_user_workspace_id(db, user.id)
    access_token = create_access_token(
        str(user.id),
        role_to_api(role) or role_to_api(AppRole.USER),
        workspace_id,
        is_super_admin=user.is_super_admin,
    )
    refresh_token = create_refresh_token(str(user.id))
    return TokenPair(access_token=access_token, refresh_token=refresh_token)


@router.post("/telegram-webapp", response_model=TokenPair)
async def telegram_webapp_login(
    payload: TelegramWebAppLoginRequest, db: AsyncSession = Depends(get_db)
) -> TokenPair:
    bot_token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip() or settings.telegram_bot_token.strip()
    if not bot_token:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Telegram bot token not configured",
        )

    init_data = payload.init_data.strip()
    if not init_data:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Missing init_data"
        )

    values = _verify_telegram_webapp_data(init_data, bot_token)
    telegram_id: int | None = None
    user_raw = values.get("user")
    if user_raw:
        try:
            user_data = json.loads(user_raw)
        except json.JSONDecodeError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid Telegram user data"
            ) from exc
        try:
            telegram_id = int(user_data.get("id"))
        except (TypeError, ValueError):
            telegram_id = None
    else:
        try:
            telegram_id = int(values.get("id"))
        except (TypeError, ValueError):
            telegram_id = None

    if telegram_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Missing Telegram user id"
        )

    result = await db.execute(
        select(TelegramUser).where(TelegramUser.telegram_id == telegram_id)
    )
    tg_user = result.scalars().first()
    if not tg_user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Telegram account not linked. Login in the bot first.",
        )

    user = await db.get(AuthCredentials, tg_user.user_id)
    if not user or not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User inactive")

    role = await UserRole.fetch_primary_role(db, user.id)
    access_token = create_access_token(
        str(user.id),
        role_to_api(role) or role_to_api(AppRole.USER),
        str(tg_user.workspace_id),
        is_super_admin=user.is_super_admin,
    )
    refresh_token = create_refresh_token(str(user.id))
    return TokenPair(access_token=access_token, refresh_token=refresh_token)


@router.post("/refresh", response_model=TokenPair)
async def refresh_token(
    payload: RefreshRequest, db: AsyncSession = Depends(get_db)
) -> TokenPair:
    try:
        token_payload = decode_token(payload.refresh_token)
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token") from exc
    if token_payload.get("type") != "refresh":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token type")
    user_id = token_payload.get("sub")
    if not user_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token subject")
    user = await db.get(AuthCredentials, user_id)
    if not user or not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User inactive")
    role = await UserRole.fetch_primary_role(db, user.id)
    workspace_id = await _get_user_workspace_id(db, user.id)
    access_token = create_access_token(
        str(user.id),
        role_to_api(role) or role_to_api(AppRole.USER),
        workspace_id,
        is_super_admin=user.is_super_admin,
    )
    new_refresh_token = create_refresh_token(str(user.id))
    return TokenPair(access_token=access_token, refresh_token=new_refresh_token)


@router.post("/logout")
async def logout() -> dict:
    return {"status": "logged_out"}


@router.post("/register", response_model=TokenPair)
async def register(payload: RegisterRequest, db: AsyncSession = Depends(get_db)) -> TokenPair:
    invitation = await db.get(Invitation, payload.invitation_id)
    if not invitation:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Invitation not found")
    if invitation.used_at:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invitation already used")
    if invitation.expires_at and invitation.expires_at < datetime.now(timezone.utc):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invitation expired")
    if invitation.confirm_token_hash and not invitation.email_confirmed_at:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invitation not confirmed",
        )

    email = normalize_email(invitation.email)
    existing = await db.execute(
        select(AuthCredentials).where(func.lower(AuthCredentials.email) == email)
    )
    user = existing.scalars().first()
    has_membership = False
    if user:
        membership_result = await db.execute(
            select(WorkspaceMember).where(WorkspaceMember.user_id == user.id)
        )
        has_membership = membership_result.scalars().first() is not None

    if user and user.is_active and has_membership:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Email already registered",
        )

    if user:
        user.is_active = True
        user.password_hash = hash_password(payload.password)
        await db.execute(delete(WorkspaceMember).where(WorkspaceMember.user_id == user.id))
        await db.execute(delete(UserRole).where(UserRole.user_id == user.id))
        result = await db.execute(select(Profile).where(Profile.user_id == user.id))
        profile = result.scalars().first()
        if profile:
            profile.full_name = payload.full_name
            profile.username = payload.username
        else:
            db.add(
                Profile(
                    user_id=user.id,
                    full_name=payload.full_name,
                    username=payload.username,
                )
            )
    else:
        user = AuthCredentials(
            email=email,
            password_hash=hash_password(payload.password),
        )
        db.add(user)
        await db.flush()
        db.add(
            Profile(
                user_id=user.id,
                full_name=payload.full_name,
                username=payload.username,
            )
        )

    user_role = UserRole(
        user_id=user.id,
        role=invitation.role,
        workspace_id=invitation.workspace_id,
    )
    db.add(user_role)

    member = WorkspaceMember(
        workspace_id=invitation.workspace_id,
        user_id=user.id,
        role=invitation.role,
    )
    db.add(member)

    invitation.used_at = datetime.now(timezone.utc)
    await db.commit()

    access_token = create_access_token(
        str(user.id),
        role_to_api(invitation.role),
        str(invitation.workspace_id),
        is_super_admin=user.is_super_admin,
    )
    refresh_token = create_refresh_token(str(user.id))
    return TokenPair(access_token=access_token, refresh_token=refresh_token)


@router.post("/workspaces")
async def create_workspace(
    payload: WorkspaceCreateRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(require_super_admin),
) -> dict:
    workspace = Workspace(
        name=payload.name,
        description=payload.description,
        created_by=current_user.id,
    )
    db.add(workspace)
    await db.flush()

    # IMPORTANT: Constraint "1 user -> 1 workspace".
    # super_admin is global and does not need membership in every workspace.
    db.add_all(build_default_ai_model_settings(workspace.id))

    await db.commit()
    return {"workspace_id": str(workspace.id)}


@router.post("/invitations/admin")
async def invite_admin(
    payload: InvitationCreateRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(require_super_admin),
) -> dict:
    try:
        invite_role = parse_app_role(payload.role)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid admin role"
        ) from exc
    if invite_role not in ADMIN_ROLES:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid admin role")
    workspace = await db.get(Workspace, payload.workspace_id)
    if not workspace:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found")

    invitation_id = await create_invitation_and_send(
        db,
        email=payload.email,
        workspace=workspace,
        role=invite_role,
        invited_by=current_user.id,
    )
    return {"invitation_id": invitation_id}


@router.post("/invitations/member")
async def invite_member(
    payload: InvitationCreateRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> dict:
    membership = await WorkspaceMember.fetch_member(db, current_user.id, payload.workspace_id)
    if not membership or membership.role not in ADMIN_ROLES:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin required")
    try:
        invite_role = parse_app_role(payload.role)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid member role"
        ) from exc
    if invite_role != AppRole.USER:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid member role")

    workspace = await db.get(Workspace, payload.workspace_id)
    if not workspace:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found")

    invitation_id = await create_invitation_and_send(
        db,
        email=payload.email,
        workspace=workspace,
        role=invite_role,
        invited_by=current_user.id,
    )
    return {"invitation_id": invitation_id}


@router.post("/invitations/confirm", response_model=InvitationConfirmResponse)
async def confirm_invitation(
    payload: InvitationConfirmRequest,
    db: AsyncSession = Depends(get_db),
) -> InvitationConfirmResponse:
    token = payload.token.strip()
    if not token:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Missing token")

    token_hash = hash_invitation_token(token)
    result = await db.execute(
        select(Invitation, Workspace)
        .join(Workspace, Workspace.id == Invitation.workspace_id)
        .where(Invitation.confirm_token_hash == token_hash)
    )
    row = result.first()
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Invitation not found")

    invitation, workspace = row
    if invitation.used_at:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invitation already used")
    if invitation.expires_at and invitation.expires_at < datetime.now(timezone.utc):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invitation expired")

    if invitation.email_confirmed_at is None:
        invitation.email_confirmed_at = datetime.now(timezone.utc)
        await db.commit()

    return InvitationConfirmResponse(
        invitation_id=str(invitation.id),
        email=invitation.email,
        workspace_name=workspace.name if workspace else None,
        expires_at=invitation.expires_at,
    )


@router.post("/invitations/check", response_model=InvitationCheckResponse)
async def check_invitation(
    payload: InvitationCheckRequest,
    db: AsyncSession = Depends(get_db),
) -> InvitationCheckResponse:
    now = datetime.now(timezone.utc)
    email = normalize_email(payload.email)
    result = await db.execute(
        select(Invitation).where(
            func.lower(Invitation.email) == email,
            Invitation.used_at.is_(None),
            or_(Invitation.expires_at.is_(None), Invitation.expires_at > now),
            *(
                [Invitation.workspace_id == payload.workspace_id]
                if payload.workspace_id
                else []
            ),
        )
    )
    invitations = result.scalars().all()
    if not invitations:
        return InvitationCheckResponse(invitation_id=None)

    eligible = [
        invite
        for invite in invitations
        if invite.confirm_token_hash is None or invite.email_confirmed_at is not None
    ]
    if len(eligible) != 1:
        return InvitationCheckResponse(invitation_id=None)

    return InvitationCheckResponse(invitation_id=str(eligible[0].id))


@router.post("/invitations/check-user", response_model=InvitationEligibilityResponse)
async def check_user_can_be_invited(
    payload: InvitationCheckRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(require_super_admin),
) -> InvitationEligibilityResponse:
    now = datetime.now(timezone.utc)
    email = normalize_email(payload.email)
    if payload.workspace_id:
        existing_invitation = await db.execute(
            select(Invitation).where(
                func.lower(Invitation.email) == email,
                Invitation.workspace_id == payload.workspace_id,
                Invitation.used_at.is_(None),
                or_(Invitation.expires_at.is_(None), Invitation.expires_at > now),
            )
        )
        invitation = existing_invitation.scalars().first()
        if invitation:
            workspace = await db.get(Workspace, invitation.workspace_id)
            return InvitationEligibilityResponse(
                can_invite=False,
                reason="already_invited",
                workspace_name=workspace.name if workspace else None,
            )

    existing_user = await db.execute(
        select(AuthCredentials).where(func.lower(AuthCredentials.email) == email)
    )
    user = existing_user.scalars().first()
    if user:
        membership = await db.execute(
            select(WorkspaceMember).where(WorkspaceMember.user_id == user.id)
        )
        membership_row = membership.scalars().first()
        if membership_row:
            workspace = await db.get(Workspace, membership_row.workspace_id)
            return InvitationEligibilityResponse(
                can_invite=False,
                reason="already_registered",
                workspace_name=workspace.name if workspace else None,
            )

    return InvitationEligibilityResponse(can_invite=True)
