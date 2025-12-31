from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.security import decode_token
from app.db.session import get_session
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.user_role import UserRole
from app.db.models.workspace_member import WorkspaceMember
from app.db.models.workspace_secret import WorkspaceSecret

security = HTTPBearer()


async def get_db() -> AsyncSession:
    async for session in get_session():
        yield session


async def get_current_user(
    credentials: HTTPAuthorizationCredentials = Depends(security),
    db: AsyncSession = Depends(get_db),
) -> AuthCredentials:
    try:
        payload = decode_token(credentials.credentials)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token"
        ) from exc
    if payload.get("type") != "access":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token type"
        )
    user_id = payload.get("sub")
    if not user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token subject"
        )
    user = await db.get(AuthCredentials, user_id)
    if not user or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="User inactive"
        )
    return user


async def _get_user_from_token(db: AsyncSession, token: str) -> AuthCredentials:
    try:
        payload = decode_token(token)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token"
        ) from exc
    if payload.get("type") != "access":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token type"
        )
    user_id = payload.get("sub")
    if not user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token subject"
        )
    user = await db.get(AuthCredentials, user_id)
    if not user or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="User inactive"
        )
    return user


async def _get_cron_secret_value(db: AsyncSession) -> str | None:
    stmt = select(WorkspaceSecret).where(WorkspaceSecret.secret_key == "CRON_SECRET")
    # Deterministic option: if configured, read CRON_SECRET from a single workspace.
    if settings.cron_secret_workspace_id:
        stmt = stmt.where(WorkspaceSecret.workspace_id == settings.cron_secret_workspace_id)
    result = await db.execute(stmt.order_by(WorkspaceSecret.updated_at.desc()))
    secret = result.scalars().first()
    if secret and secret.secret_value:
        return secret.secret_value
    return settings.cron_secret or None


async def require_cron_secret(
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> None:
    expected_secret = await _get_cron_secret_value(db)
    cron_secret = request.headers.get("x-cron-secret")
    if cron_secret and expected_secret and cron_secret == expected_secret:
        return

    auth_header = request.headers.get("Authorization")
    if auth_header and auth_header.startswith("Bearer "):
        token = auth_header.removeprefix("Bearer ").strip()
        if token:
            user = await _get_user_from_token(db, token)
            role = await UserRole.fetch_primary_role(db, user.id)
            if role == "super_admin":
                return

    raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized")


async def require_super_admin(
    current_user: AuthCredentials = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> AuthCredentials:
    role = await UserRole.fetch_primary_role(db, current_user.id)
    if role != "super_admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Super admin required"
        )
    return current_user


async def require_workspace_admin(
    workspace_id: str,
    current_user: AuthCredentials = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> AuthCredentials:
    membership = await WorkspaceMember.fetch_member(db, current_user.id, workspace_id)
    if not membership or membership.role not in {"workspace_admin", "admin"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Workspace admin required"
        )
    return current_user
