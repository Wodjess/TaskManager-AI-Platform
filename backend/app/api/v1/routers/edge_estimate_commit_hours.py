from __future__ import annotations

import asyncio
import uuid
from dataclasses import dataclass
from datetime import date, datetime, time, timezone

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.deps import get_db
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.profile import Profile
from app.db.models.task import Task
from app.db.models.workspace import Workspace
from app.db.models.app_role import AppRole
from app.db.models.workspace_member import WorkspaceMember
from app.db.models.workspace_secret import WorkspaceSecret
from app.schemas.edge_estimate_commit_hours import (
    EdgeEstimateCommitHoursRequest,
    EdgeEstimateCommitHoursResponse,
    EdgeEstimateCommitHoursResult,
)
from app.db.models.git_push_event import GitPushEvent
from app.services.ai_client import AIClient
from app.services.git_providers import GitProviderService, GitProviderConfig

router = APIRouter(prefix="/edge", tags=["edge-ai"])

ACTION_KEY = "commit_hours_estimation"
MAX_TOKENS = settings.estimate_commit_hours_max_tokens

PRIMARY_EXTENSIONS = [".sh", ".py", ".cs", ".js", ".jsx", ".bsl", ".swift", ".kt", ".xml", ".java"]
SECONDARY_EXTENSIONS = [
    ".ts",
    ".tsx",
    ".json",
    ".yaml",
    ".yml",
    ".md",
    ".sql",
    ".html",
    ".css",
    ".scss",
]
ALL_EXTENSIONS = PRIMARY_EXTENSIONS + SECONDARY_EXTENSIONS
MAX_LINES_SECONDARY = 100


@dataclass(slots=True)
class CommitFile:
    filename: str
    status: str
    additions: int
    deletions: int
    patch: str


@dataclass(slots=True)
class CommitData:
    sha: str
    message: str
    timestamp: str
    repo: str
    branch: str
    stats: dict[str, int]
    files: list[CommitFile]


@dataclass(slots=True)
class UserCommits:
    user_id: str
    username: str
    full_name: str
    git_username: str
    date: str
    commits: list[CommitData]
    total_stats: dict[str, int | str | None]


def _truncate_patch(patch: str | None, filename: str) -> str:
    if not patch:
        return ""
    ext = filename[filename.rfind(".") :].lower() if "." in filename else ""
    is_primary = ext in PRIMARY_EXTENSIONS
    lines = patch.split("\n")
    if is_primary:
        if len(lines) > 500:
            return "\n".join(lines[:500]) + "\n... (truncated, too large)"
        return patch
    if len(lines) > MAX_LINES_SECONDARY:
        return "\n".join(lines[:MAX_LINES_SECONDARY]) + (
            f"\n... (truncated at {MAX_LINES_SECONDARY} lines)"
        )
    return patch


def _parse_iso_date(value: str) -> date:
    try:
        return datetime.fromisoformat(value).date()
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid date format"
        ) from exc


def _build_date_range(target_date: str) -> tuple[str, str]:
    parsed_date = _parse_iso_date(target_date)
    start_dt = datetime.combine(parsed_date, time.min, tzinfo=timezone.utc)
    end_dt = datetime.combine(parsed_date, time.max, tzinfo=timezone.utc)
    return start_dt.isoformat(), end_dt.isoformat()


async def _get_user_and_payload(
    db: AsyncSession, token: str
) -> tuple[AuthCredentials, dict]:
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
    return user, payload


async def _get_cron_secret_value(db: AsyncSession) -> str | None:
    stmt = select(WorkspaceSecret).where(WorkspaceSecret.secret_key == "CRON_SECRET")
    if settings.cron_secret_workspace_id:
        stmt = stmt.where(WorkspaceSecret.workspace_id == settings.cron_secret_workspace_id)
    result = await db.execute(stmt.order_by(WorkspaceSecret.updated_at.desc()))
    secret = result.scalars().first()
    if secret and secret.secret_value:
        return secret.secret_value
    return settings.cron_secret or None


async def _resolve_workspace_access(
    db: AsyncSession, request: Request, workspace_id: str | None
) -> tuple[AuthCredentials | None, str]:
    auth_header = request.headers.get("Authorization") or ""
    token = None
    user = None
    payload: dict = {}
    if auth_header.startswith("Bearer "):
        token = auth_header.removeprefix("Bearer ").strip()
        if token:
            user, payload = await _get_user_and_payload(db, token)

    cron_secret = request.headers.get("x-cron-secret")
    expected_secret = await _get_cron_secret_value(db)
    cron_ok = bool(cron_secret and expected_secret and cron_secret == expected_secret)

    if not cron_ok and not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized"
        )

    token_workspace_id = payload.get("workspace_id") if payload else None
    if token_workspace_id and workspace_id and token_workspace_id != workspace_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Workspace mismatch",
        )
    resolved_workspace_id = token_workspace_id or workspace_id
    if not resolved_workspace_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Workspace ID is required",
        )
    workspace = await db.get(Workspace, resolved_workspace_id)
    if not workspace:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found"
        )

    if user:
        if not user.is_super_admin:
            membership = await WorkspaceMember.fetch_member(
                db, user.id, str(resolved_workspace_id)
            )
            if not membership:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="User is not part of the workspace",
                )

    return user, str(resolved_workspace_id)


def _matches_author(
    name: str, 
    login: str, 
    target: str, 
    commit_email: str | None = None,
    profile_email: str | None = None,
) -> bool:
    """Match commit author to profile.
    
    Args:
        name: Author name from commit (author_name)
        login: Author login from commit (usually empty for GitLab)
        target: Target username from profile (gitlab_username) - may contain email if @ present
        commit_email: Email from commit (author_email from GitLab API)
        profile_email: Email from auth_credentials (fallback)
    """
    # Priority 1: If target (gitlab_username) contains @, it's an email - match directly
    if commit_email and target and "@" in target:
        if commit_email.lower().strip() == target.lower().strip():
            return True
    
    # Priority 2: Match with auth_credentials email (fallback)
    if commit_email and profile_email:
        if commit_email.lower().strip() == profile_email.lower().strip():
            return True
    
    # Priority 3: Standard matching by username/name
    normalized_target = target.lower().strip().lstrip("@")
    author_name = name.lower().strip()
    author_login = login.lower().strip()
    commit_email_prefix = (commit_email or "").lower().split("@")[0]

    candidates = {author_name, author_login, commit_email_prefix}
    if normalized_target in candidates:
        return True
    if author_name and (author_name in normalized_target or normalized_target in author_name):
        return True
    if author_login and (author_login in normalized_target or normalized_target in author_login):
        return True
    if commit_email_prefix and (
        commit_email_prefix in normalized_target or normalized_target in commit_email_prefix
    ):
        return True
    return False


async def _fetch_with_retry(
    client: httpx.AsyncClient,
    url: str,
    headers: dict[str, str],
    params: dict[str, str] | None = None,
    retries: int = 3,
) -> httpx.Response:
    for attempt in range(retries):
        try:
            response = await client.get(url, headers=headers, params=params)
        except httpx.HTTPError:
            if attempt == retries - 1:
                raise
            await asyncio.sleep(1 * (attempt + 1))
            continue
        if response.status_code == 429 and attempt < retries - 1:
            await asyncio.sleep(5 * (attempt + 1))
            continue
        return response
    return response


async def _get_project_branches_gitlab(
    client: httpx.AsyncClient,
    base_url: str,
    token: str,
    project_id: int,
) -> list[str]:
    response = await _fetch_with_retry(
        client,
        f"{base_url}/projects/{project_id}/repository/branches",
        headers={"PRIVATE-TOKEN": token, "Content-Type": "application/json"},
        params={"per_page": "100"},
    )
    if response.status_code >= 400:
        return []
    data = response.json()
    return [branch.get("name") for branch in data if branch.get("name")]


async def _get_project_branches_github(
    client: httpx.AsyncClient,
    token: str,
    repo_full_name: str,
) -> list[str]:
    response = await _fetch_with_retry(
        client,
        f"https://api.github.com/repos/{repo_full_name}/branches",
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github.v3+json",
        },
        params={"per_page": "100"},
    )
    if response.status_code >= 400:
        return []
    data = response.json()
    return [branch.get("name") for branch in data if branch.get("name")]


async def _get_commits_for_date_gitlab(
    client: httpx.AsyncClient,
    base_url: str,
    token: str,
    project_id: int,
    branch: str,
    target_date: str,
    author_username: str | None = None,
) -> list[dict]:
    start_date, end_date = _build_date_range(target_date)
    params = {
        "ref_name": branch,
        "since": start_date,
        "until": end_date,
        "per_page": "100",
    }
    if author_username:
        params["author_username"] = author_username.lstrip("@")
    response = await _fetch_with_retry(
        client,
        f"{base_url}/projects/{project_id}/repository/commits",
        headers={"PRIVATE-TOKEN": token, "Content-Type": "application/json"},
        params=params,
    )
    if response.status_code >= 400:
        return []
    return response.json()


async def _get_commits_for_date_github(
    client: httpx.AsyncClient,
    token: str,
    repo_full_name: str,
    branch: str,
    target_date: str,
) -> list[dict]:
    start_date, end_date = _build_date_range(target_date)
    response = await _fetch_with_retry(
        client,
        f"https://api.github.com/repos/{repo_full_name}/commits",
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github.v3+json",
        },
        params={
            "sha": branch,
            "since": start_date,
            "until": end_date,
            "per_page": "100",
        },
    )
    if response.status_code >= 400:
        return []
    return response.json()


async def _get_commit_diff_gitlab(
    client: httpx.AsyncClient,
    base_url: str,
    token: str,
    project_id: int,
    sha: str,
) -> list[dict]:
    response = await _fetch_with_retry(
        client,
        f"{base_url}/projects/{project_id}/repository/commits/{sha}/diff",
        headers={"PRIVATE-TOKEN": token, "Content-Type": "application/json"},
    )
    if response.status_code >= 400:
        return []
    return response.json()


async def _get_commit_diff_github(
    client: httpx.AsyncClient,
    token: str,
    repo_full_name: str,
    sha: str,
) -> list[dict]:
    response = await _fetch_with_retry(
        client,
        f"https://api.github.com/repos/{repo_full_name}/commits/{sha}",
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github.v3+json",
        },
    )
    if response.status_code >= 400:
        return []
    data = response.json()
    files = data.get("files") or []
    return [
        {
            "new_path": file.get("filename"),
            "old_path": file.get("filename"),
            "new_file": file.get("status") == "added",
            "deleted_file": file.get("status") == "removed",
            "diff": file.get("patch") or "",
        }
        for file in files
    ]


def _extract_extension(filename: str) -> str:
    if "." not in filename:
        return ""
    return filename[filename.rfind(".") :].lower()


def _count_patch_lines(patch: str) -> tuple[int, int]:
    additions = 0
    deletions = 0
    for line in patch.split("\n"):
        if line.startswith("+++") or line.startswith("---"):
            continue
        if line.startswith("+"):
            additions += 1
        elif line.startswith("-"):
            deletions += 1
    return additions, deletions


def _parse_commit_timestamp(value: str) -> float:
    if not value:
        return 0.0
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def _build_prompt(user_commits: UserCommits) -> str:
    commits_block = "\n".join(
        (
            f"\n--- КОММИТ {index + 1} ---\n"
            f"SHA: {commit.sha[:8]}\n"
            f"Время пуша на сервер: {commit.timestamp or 'нет данных'}\n"
            f"Репозиторий: {commit.repo} (ветка: {commit.branch})\n"
            f"Сообщение: {commit.message}\n"
            f"Статистика: +{commit.stats['additions']} -{commit.stats['deletions']} "
            f"({commit.stats['changedFiles']} файлов)\n\n"
            f"Файлы:\n"
            + "\n".join(
                (
                    f"  {file.filename} ({file.status}): +{file.additions} -{file.deletions}\n"
                    f"  ```\n{file.patch}\n```"
                    if file.patch
                    else f"  {file.filename} ({file.status}): +{file.additions} -{file.deletions}\n  (без diff)"
                    for file in commit.files
                )
            )
            for index, commit in enumerate(user_commits.commits)
        )
    )

    return (
        f"Проанализируй коммиты разработчика {user_commits.full_name} "
        f"(Git: {user_commits.git_username}) за {user_commits.date}.\n\n"
        "ВАЖНО: Все временные метки получены с сервера в момент пуша (push) и НЕ могут "
        "быть подделаны разработчиком. Локальные даты коммитов (authored_date) намеренно "
        "исключены, так как их можно подделать.\n"
        "Если у коммита указано 'нет данных' для времени пуша, значит вебхук ещё не был "
        "настроен в момент пуша — в этом случае оценивай время только по объёму и "
        "сложности кода, без учёта временных рамок.\n\n"
        "СТАТИСТИКА ДНЯ:\n"
        f"- Всего коммитов: {user_commits.total_stats['totalCommits']}\n"
        f"- Добавлено строк: {user_commits.total_stats['totalAdditions']}\n"
        f"- Удалено строк: {user_commits.total_stats['totalDeletions']}\n"
        f"- Изменено файлов: {user_commits.total_stats['totalFiles']}\n"
        f"- Первый пуш: {user_commits.total_stats['firstCommit'] or 'нет данных'}\n"
        f"- Последний пуш: {user_commits.total_stats['lastCommit'] or 'нет данных'}\n\n"
        "КОММИТЫ:\n"
        f"{commits_block}\n\n"
        "ЗАДАЧА:\n"
        "Оцени, сколько ЧАСОВ разработчик потратил на написание этого кода. Учитывай:\n"
        "1. Количество новых фич\n"
        "2. Количество и качество кода (чем хуже код, тем быстрее он написан)\n"
        "3. Время между пушами на сервер (если данные доступны)\n"
        "4. Типичную скорость разработки для такого типа задач\n\n"
        "Ответь в формате JSON:\n"
        "{\n"
        '  "estimated_hours": <число с точностью до 0.5>,\n'
        '  "reasoning": "<краткое объяснение оценки на русском>"\n'
        "}"
    )


def _build_system_prompt() -> str:
    return (
        "Ты эксперт по оценке времени разработки программного обеспечения. "
        "Анализируй код и коммиты, чтобы точно оценить затраченное время. "
        "Всегда отвечай валидным JSON."
    )


def _parse_ai_response(payload: dict) -> tuple[float, str]:
    hours = payload.get("estimated_hours")
    if isinstance(hours, str):
        try:
            hours_value = float(hours.replace(",", "."))
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="Invalid AI response",
            ) from exc
    elif isinstance(hours, (int, float)):
        hours_value = float(hours)
    else:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Invalid AI response",
        )
    reasoning = payload.get("reasoning") or "Не удалось получить объяснение"
    return hours_value, reasoning


async def _collect_user_commits(
    git_username: str,
    target_date: str,
    provider: GitProviderConfig,
    projects: list[dict],
    git_email: str | None = None,
    push_timestamps: dict[str, str] | None = None,
) -> list[CommitData]:
    commits: list[CommitData] = []
    seen_shas: set[str] = set()
    timeout = httpx.Timeout(30.0)

    async with httpx.AsyncClient(timeout=timeout) as client:
        if provider.provider == "gitlab":
            for project in projects:
                project_id = project.get("id")
                if not project_id:
                    continue
                branches = await _get_project_branches_gitlab(
                    client, provider.base_url or "", provider.token, project_id
                )
                for branch in branches:
                    branch_commits = await _get_commits_for_date_gitlab(
                        client,
                        provider.base_url or "",
                        provider.token,
                        project_id,
                        branch,
                        target_date,
                        None,
                    )
                    for commit in branch_commits:
                        author_name = commit.get("author_name") or ""
                        author_email = commit.get("author_email") or ""
                        if not _matches_author(author_name, "", git_username, author_email, git_email):
                            continue
                        sha = commit.get("id") or ""
                        if not sha or sha in seen_shas:
                            continue
                        seen_shas.add(sha)
                        diffs = await _get_commit_diff_gitlab(
                            client,
                            provider.base_url or "",
                            provider.token,
                            project_id,
                            sha,
                        )
                        relevant_files = []
                        for diff in diffs:
                            filename = diff.get("new_path") or diff.get("old_path") or ""
                            if _extract_extension(filename) not in ALL_EXTENSIONS:
                                continue
                            relevant_files.append(diff)
                        if not relevant_files:
                            continue
                        stats = {"additions": 0, "deletions": 0, "changedFiles": len(relevant_files)}
                        files: list[CommitFile] = []
                        for diff in relevant_files:
                            filename = diff.get("new_path") or diff.get("old_path") or ""
                            patch = diff.get("diff") or ""
                            additions, deletions = _count_patch_lines(patch)
                            stats["additions"] += additions
                            stats["deletions"] += deletions
                            files.append(
                                CommitFile(
                                    filename=filename,
                                    status=(
                                        "added"
                                        if diff.get("new_file")
                                        else "removed"
                                        if diff.get("deleted_file")
                                        else "modified"
                                    ),
                                    additions=additions,
                                    deletions=deletions,
                                    patch=_truncate_patch(patch, filename),
                                )
                            )
                        push_ts = (push_timestamps or {}).get(sha, "")
                        commits.append(
                            CommitData(
                                sha=sha,
                                message=commit.get("message") or "",
                                timestamp=push_ts,
                                repo=project.get("name") or "",
                                branch=branch,
                                stats=stats,
                                files=files,
                            )
                        )
        else:
            for project in projects:
                repo_full_name = project.get("full_name") or ""
                if not repo_full_name:
                    continue
                branches = await _get_project_branches_github(
                    client, provider.token, repo_full_name
                )
                for branch in branches:
                    branch_commits = await _get_commits_for_date_github(
                        client, provider.token, repo_full_name, branch, target_date
                    )
                    for commit in branch_commits:
                        commit_meta = commit.get("commit") or {}
                        author_meta = commit_meta.get("author") or {}
                        author_name = author_meta.get("name") or ""
                        author_login = (commit.get("author") or {}).get("login") or ""
                        if not _matches_author(author_name, author_login, git_username):
                            continue
                        sha = commit.get("sha") or ""
                        if not sha or sha in seen_shas:
                            continue
                        seen_shas.add(sha)
                        diffs = await _get_commit_diff_github(
                            client, provider.token, repo_full_name, sha
                        )
                        relevant_files = []
                        for diff in diffs:
                            filename = diff.get("new_path") or diff.get("old_path") or ""
                            if _extract_extension(filename) not in ALL_EXTENSIONS:
                                continue
                            relevant_files.append(diff)
                        if not relevant_files:
                            continue
                        stats = {"additions": 0, "deletions": 0, "changedFiles": len(relevant_files)}
                        files: list[CommitFile] = []
                        for diff in relevant_files:
                            filename = diff.get("new_path") or diff.get("old_path") or ""
                            patch = diff.get("diff") or ""
                            additions, deletions = _count_patch_lines(patch)
                            stats["additions"] += additions
                            stats["deletions"] += deletions
                            files.append(
                                CommitFile(
                                    filename=filename,
                                    status=(
                                        "added"
                                        if diff.get("new_file")
                                        else "removed"
                                        if diff.get("deleted_file")
                                        else "modified"
                                    ),
                                    additions=additions,
                                    deletions=deletions,
                                    patch=_truncate_patch(patch, filename),
                                )
                            )
                        push_ts = (push_timestamps or {}).get(sha, "")
                        commits.append(
                            CommitData(
                                sha=sha,
                                message=commit_meta.get("message") or "",
                                timestamp=push_ts,
                                repo=project.get("name") or "",
                                branch=branch,
                                stats=stats,
                                files=files,
                            )
                        )

    commits.sort(key=lambda item: _parse_commit_timestamp(item.timestamp))
    return commits


async def _get_workspace_members(db: AsyncSession, workspace_id: str) -> list[uuid.UUID]:
    result = await db.execute(
        select(WorkspaceMember.user_id).where(
            WorkspaceMember.workspace_id == workspace_id
        )
    )
    return list(result.scalars().all())


async def _get_workspace_admin_id(db: AsyncSession, workspace_id: str) -> uuid.UUID | None:
    result = await db.execute(
        select(WorkspaceMember.user_id)
        .where(WorkspaceMember.workspace_id == workspace_id)
        .where(WorkspaceMember.role.in_([AppRole.ADMIN]))
        .limit(1)
    )
    return result.scalars().first()

async def run_estimate_commit_hours(
    db: AsyncSession,
    workspace_id: str,
    target_date: str | None,
    user_id: str | None = None,
    force: bool = False,
) -> EdgeEstimateCommitHoursResponse:
    target_date = target_date or datetime.now(timezone.utc).date().isoformat()
    try:
        target_workspace_uuid = uuid.UUID(workspace_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid workspace ID",
        ) from exc

    user_filter_id = None
    if user_id:
        try:
            user_filter_id = uuid.UUID(user_id)
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid user ID",
            ) from exc

    member_ids = await _get_workspace_members(db, workspace_id)
    if not member_ids:
        return EdgeEstimateCommitHoursResponse(
            success=True,
            date=target_date,
            message="Нет пользователей в workspace",
            results=[],
        )

    query = (
        select(Profile)
        .where(Profile.auto_time_enabled.is_(True))
        .where(Profile.username.is_not(None))
        .where(Profile.user_id.in_(member_ids))
    )
    if user_filter_id:
        query = query.where(Profile.user_id == user_filter_id)

    result = await db.execute(query)
    users = result.scalars().all()
    if not users:
        return EdgeEstimateCommitHoursResponse(
            success=True,
            date=target_date,
            message="Нет пользователей с включенным Авто Время",
            results=[],
        )

    # Get emails from auth_credentials for fallback matching
    user_ids = [u.user_id for u in users]
    emails_result = await db.execute(
        select(AuthCredentials.id, AuthCredentials.email).where(
            AuthCredentials.id.in_(user_ids)
        )
    )
    user_emails = {str(row.id): row.email for row in emails_result.fetchall()}

    git_service = GitProviderService(db)
    provider, projects = await git_service.list_projects_for_commit_hours(workspace_id)
    if not projects:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No repositories found",
        )

    # Fetch server-verified push timestamps for the target date
    push_date = _parse_iso_date(target_date)
    push_start = datetime.combine(push_date, time.min, tzinfo=timezone.utc)
    push_end = datetime.combine(push_date, time.max, tzinfo=timezone.utc)
    push_events_result = await db.execute(
        select(GitPushEvent.commit_sha, GitPushEvent.pushed_at).where(
            GitPushEvent.workspace_id == target_workspace_uuid,
            GitPushEvent.pushed_at >= push_start,
            GitPushEvent.pushed_at <= push_end,
        )
    )
    push_timestamps: dict[str, str] = {
        row.commit_sha: row.pushed_at.isoformat()
        for row in push_events_result.fetchall()
    }

    results: list[EdgeEstimateCommitHoursResult] = []

    for user in users:
        username = user.username or ""
        try:
            formatted_date = datetime.fromisoformat(target_date).strftime("%d.%m")
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid date format",
            ) from exc
        task_title = f"Автоматический подсчет времени за дату: {formatted_date}"

        existing_task_result = await db.execute(
            select(Task)
            .where(Task.assigned_to == user.user_id)
            .where(Task.title == task_title)
            .where(Task.workspace_id == target_workspace_uuid)
        )
        existing_task = existing_task_result.scalars().first()
        if existing_task and not force:
            results.append(
                EdgeEstimateCommitHoursResult(
                    user_id=str(user.user_id),
                    username=username,
                    status="skipped",
                    reason="Задача уже существует",
                )
            )
            continue

        git_username = user.gitlab_username or username
        if git_username.startswith("@"):
            git_username = git_username[1:]
        # If gitlab_username contains @, it's an email - use it directly
        # Otherwise fallback to auth_credentials email
        if user.gitlab_username and "@" in user.gitlab_username:
            profile_email = user.gitlab_username
        else:
            profile_email = user_emails.get(str(user.user_id))

        commits = await _collect_user_commits(
            git_username,
            target_date,
            provider,
            projects,
            profile_email,
            push_timestamps,
        )
        if not commits:
            results.append(
                EdgeEstimateCommitHoursResult(
                    user_id=str(user.user_id),
                    username=username,
                    status="skipped",
                    reason="Нет коммитов за этот день",
                )
            )
            continue

        total_stats = {
            "totalAdditions": sum(commit.stats["additions"] for commit in commits),
            "totalDeletions": sum(commit.stats["deletions"] for commit in commits),
            "totalFiles": sum(commit.stats["changedFiles"] for commit in commits),
            "totalCommits": len(commits),
            "firstCommit": commits[0].timestamp if commits else None,
            "lastCommit": commits[-1].timestamp if commits else None,
        }
        user_commits = UserCommits(
            user_id=str(user.user_id),
            username=username,
            full_name=user.full_name or username,
            git_username=git_username,
            date=target_date,
            commits=commits,
            total_stats=total_stats,
        )

        client = AIClient(db)
        try:
            response_payload = await client.chat_json_payload(
                action_key=ACTION_KEY,
                workspace_id=target_workspace_uuid,
                messages=[
                    {"role": "system", "content": _build_system_prompt()},
                    {"role": "user", "content": _build_prompt(user_commits)},
                ],
                max_tokens=MAX_TOKENS,
            )
            hours, reasoning = _parse_ai_response(response_payload)
        except HTTPException as exc:
            if exc.status_code == status.HTTP_404_NOT_FOUND and "Secret" in str(
                exc.detail
            ):
                error_message = "Provider API key not configured"
            elif exc.status_code == status.HTTP_502_BAD_GATEWAY:
                error_message = "Ошибка парсинга ответа AI"
            else:
                error_message = str(exc.detail)
            results.append(
                EdgeEstimateCommitHoursResult(
                    user_id=str(user.user_id),
                    username=username,
                    status="error",
                    error=error_message,
                )
            )
            continue

        admin_id = await _get_workspace_admin_id(db, workspace_id)
        assigned_by = admin_id or user.user_id

        if existing_task and force:
            existing_task.estimated_hours = hours
            existing_task.description = reasoning
            existing_task.updated_at = datetime.now(timezone.utc)
            await db.commit()
        else:
            task = Task(
                title=task_title,
                description=reasoning,
                status="completed",
                assigned_to=user.user_id,
                assigned_by=assigned_by,
                estimated_hours=hours,
                completed_at=datetime.now(timezone.utc),
                workspace_id=target_workspace_uuid,
            )
            db.add(task)
            await db.commit()

        results.append(
            EdgeEstimateCommitHoursResult(
                user_id=str(user.user_id),
                username=username,
                status="success",
                hours=hours,
                reasoning=reasoning,
                commits_count=len(commits),
            )
        )

    return EdgeEstimateCommitHoursResponse(
        success=True,
        date=target_date,
        results=results,
    )


@router.post(
    "/estimate-commit-hours",
    response_model=EdgeEstimateCommitHoursResponse,
)
async def estimate_commit_hours(
    payload: EdgeEstimateCommitHoursRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeEstimateCommitHoursResponse:
    current_user, workspace_id = await _resolve_workspace_access(
        db, request, payload.workspace_id
    )
    return await run_estimate_commit_hours(
        db=db,
        workspace_id=workspace_id,
        target_date=payload.date,
        user_id=payload.user_id,
        force=payload.force,
    )
