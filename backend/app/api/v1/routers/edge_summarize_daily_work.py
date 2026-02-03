from __future__ import annotations

import asyncio
import uuid
from dataclasses import asdict, dataclass
from datetime import date, datetime, time, timezone
from urllib.parse import quote

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.routers.edge_estimate_commit_hours import _resolve_workspace_access
from app.core.config import settings
from app.core.deps import get_db
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.daily_summary import DailySummary
from app.db.models.profile import Profile
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.edge_summarize_daily_work import (
    DailyCommit,
    DailyUserSummary,
    EdgeSummarizeDailyWorkRequest,
    EdgeSummarizeDailyWorkResponse,
)
from app.services.ai_client import AIClient
from app.services.git_providers import GitProviderService, GitProviderConfig

router = APIRouter(prefix="/edge", tags=["edge-ai"])

ACTION_KEY = "daily_summary"
MAX_TOKENS = settings.summarize_daily_work_max_tokens


@dataclass(slots=True)
class CommitRecord:
    sha: str
    message: str
    repo: str
    branch: str
    date: str
    author_login: str
    author_name: str
    author_email: str
    diff: str | None = None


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


def _normalize(value: str) -> str:
    return value.lower().strip()


def _matches_name(commit_author: str, profile_name: str | None) -> bool:
    if not profile_name:
        return False
    author = _normalize(commit_author)
    profile = _normalize(profile_name)
    if not author or not profile:
        return False
    if author == profile:
        return True
    if author in profile or profile in author:
        return True
    author_first = author.split()[0]
    profile_first = profile.split()[0]
    if author_first == profile_first and len(author_first) >= 3:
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


async def _list_projects_gitlab(
    client: httpx.AsyncClient, provider: GitProviderConfig
) -> list[dict]:
    response = await _fetch_with_retry(
        client,
        f"{provider.base_url}/projects",
        headers={"PRIVATE-TOKEN": provider.token, "Content-Type": "application/json"},
        params={"min_access_level": "10", "per_page": "100", "order_by": "last_activity_at"},
    )
    if response.status_code >= 400:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Failed to fetch repositories",
        )
    return response.json()


async def _list_repos_github(
    client: httpx.AsyncClient, provider: GitProviderConfig
) -> list[dict]:
    response = await _fetch_with_retry(
        client,
        "https://api.github.com/user/repos",
        headers={
            "Authorization": f"Bearer {provider.token}",
            "Accept": "application/vnd.github.v3+json",
        },
        params={"per_page": "100", "sort": "updated"},
    )
    if response.status_code >= 400:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Failed to fetch repositories",
        )
    return response.json()


async def _list_branches_gitlab(
    client: httpx.AsyncClient, provider: GitProviderConfig, project_path: str
) -> list[dict]:
    response = await _fetch_with_retry(
        client,
        f"{provider.base_url}/projects/{project_path}/repository/branches",
        headers={"PRIVATE-TOKEN": provider.token, "Content-Type": "application/json"},
        params={"per_page": "100"},
    )
    if response.status_code >= 400:
        return []
    return response.json()


async def _list_branches_github(
    client: httpx.AsyncClient, provider: GitProviderConfig, full_name: str
) -> list[dict]:
    response = await _fetch_with_retry(
        client,
        f"https://api.github.com/repos/{full_name}/branches",
        headers={
            "Authorization": f"Bearer {provider.token}",
            "Accept": "application/vnd.github.v3+json",
        },
        params={"per_page": "100"},
    )
    if response.status_code >= 400:
        return []
    return response.json()


async def _list_commits_gitlab(
    client: httpx.AsyncClient,
    provider: GitProviderConfig,
    project_path: str,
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
        f"{provider.base_url}/projects/{project_path}/repository/commits",
        headers={"PRIVATE-TOKEN": provider.token, "Content-Type": "application/json"},
        params=params,
    )
    if response.status_code >= 400:
        return []
    return response.json()


async def _list_commits_github(
    client: httpx.AsyncClient,
    provider: GitProviderConfig,
    full_name: str,
    branch: str,
    target_date: str,
) -> list[dict]:
    start_date, end_date = _build_date_range(target_date)
    response = await _fetch_with_retry(
        client,
        f"https://api.github.com/repos/{full_name}/commits",
        headers={
            "Authorization": f"Bearer {provider.token}",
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


async def _load_diff_gitlab(
    client: httpx.AsyncClient,
    provider: GitProviderConfig,
    project_path: str,
    sha: str,
) -> str | None:
    response = await _fetch_with_retry(
        client,
        f"{provider.base_url}/projects/{project_path}/repository/commits/{sha}/diff",
        headers={"PRIVATE-TOKEN": provider.token, "Content-Type": "application/json"},
    )
    if response.status_code >= 400:
        return None
    diffs = response.json()
    diff_text = "\n".join([diff.get("diff") or "" for diff in diffs])
    if len(diff_text) > 30000:
        return diff_text[:30000] + "\n... (truncated)"
    return diff_text


async def _load_diff_github(
    client: httpx.AsyncClient,
    provider: GitProviderConfig,
    full_name: str,
    sha: str,
) -> str | None:
    response = await _fetch_with_retry(
        client,
        f"https://api.github.com/repos/{full_name}/commits/{sha}",
        headers={
            "Authorization": f"Bearer {provider.token}",
            "Accept": "application/vnd.github.v3+json",
        },
    )
    if response.status_code >= 400:
        return None
    data = response.json()
    diff_text = "\n".join([(file.get("patch") or "") for file in data.get("files") or []])
    if len(diff_text) > 30000:
        return diff_text[:30000] + "\n... (truncated)"
    return diff_text


async def _collect_commits(
    provider: GitProviderConfig, target_date: str, profiles: list[Profile]
) -> list[CommitRecord]:
    commits: list[CommitRecord] = []
    seen_shas: set[str] = set()

    timeout = httpx.Timeout(60.0)
    async with httpx.AsyncClient(timeout=timeout) as client:
        if provider.provider == "gitlab":
            projects = await _list_projects_gitlab(client, provider)
            for project in projects:
                project_path = project.get("path_with_namespace")
                if not project_path:
                    continue
                encoded_path = quote(project_path, safe="")
                branches = await _list_branches_gitlab(client, provider, encoded_path)
                for branch in branches:
                    branch_name = branch.get("name") or ""
                    if not branch_name:
                        continue
                    gitlab_commits = await _list_commits_gitlab(
                        client,
                        provider,
                        encoded_path,
                        branch_name,
                        target_date,
                        None,
                    )
                    for commit in gitlab_commits:
                        sha = commit.get("id")
                        if not sha or sha in seen_shas:
                            continue
                        seen_shas.add(sha)
                        commit_date = commit.get("authored_date")
                        if not commit_date:
                            continue
                        commit_date_str = commit_date.split("T")[0]
                        if commit_date_str != target_date:
                            continue
                        commits.append(
                            CommitRecord(
                                sha=sha,
                                message=commit.get("message") or "",
                                repo=project.get("name") or "",
                                branch=branch_name,
                                date=commit_date,
                                author_login="",
                                author_name=commit.get("author_name") or "",
                                author_email=commit.get("author_email") or "",
                            )
                        )
            for commit in commits:
                project = next(
                    (proj for proj in projects if proj.get("name") == commit.repo),
                    None,
                )
                if not project:
                    continue
                project_path = project.get("path_with_namespace")
                if not project_path:
                    continue
                encoded_path = quote(project_path, safe="")
                diff_text = await _load_diff_gitlab(
                    client, provider, encoded_path, commit.sha
                )
                commit.diff = diff_text
            return commits

        repos = await _list_repos_github(client, provider)
        for repo in repos:
            full_name = repo.get("full_name")
            if not full_name:
                continue
            branches = await _list_branches_github(client, provider, full_name)
            for branch in branches:
                branch_name = branch.get("name") or ""
                if not branch_name:
                    continue
                github_commits = await _list_commits_github(
                    client,
                    provider,
                    full_name,
                    branch_name,
                    target_date,
                )
                for commit in github_commits:
                    sha = commit.get("sha")
                    if not sha or sha in seen_shas:
                        continue
                    seen_shas.add(sha)
                    commit_date = ((commit.get("commit") or {}).get("author") or {}).get(
                        "date"
                    )
                    if not commit_date:
                        continue
                    commit_date_str = commit_date.split("T")[0]
                    if commit_date_str != target_date:
                        continue
                    author_data = commit.get("commit") or {}
                    author_meta = author_data.get("author") or {}
                    commits.append(
                        CommitRecord(
                            sha=sha,
                            message=author_data.get("message") or "",
                            repo=repo.get("name") or "",
                            branch=branch_name,
                            date=commit_date,
                            author_login=(commit.get("author") or {}).get("login") or "",
                            author_name=author_meta.get("name") or "",
                            author_email=author_meta.get("email") or "",
                        )
                    )
        for commit in commits:
            repo = next((r for r in repos if r.get("name") == commit.repo), None)
            if not repo:
                continue
            full_name = repo.get("full_name")
            if not full_name:
                continue
            diff_text = await _load_diff_github(client, provider, full_name, commit.sha)
            commit.diff = diff_text
        return commits


def _map_profile_by_username(profiles: list[Profile]) -> dict[str, Profile]:
    return {profile.username: profile for profile in profiles if profile.username}


def _match_commit_to_profile(commit: CommitRecord, profiles: list[Profile], profile_emails: dict[str, str] | None = None) -> Profile | None:
    """Match commit author to profile.
    
    Args:
        commit: Commit record with author info
        profiles: List of profiles to match against
        profile_emails: Optional dict mapping user_id -> email from auth_credentials
    """
    author_name = commit.author_name or ""
    author_login = commit.author_login or ""
    author_email = commit.author_email or ""
    
    for profile in profiles:
        if not profile.username:
            continue
        
        # Priority 1: If gitlab_username contains @ (is email), match with author_email
        if author_email and profile.gitlab_username and "@" in profile.gitlab_username:
            if _normalize(author_email) == _normalize(profile.gitlab_username):
                return profile
        
        # Priority 2: Match with auth_credentials email (fallback)
        if author_email and profile_emails:
            profile_email = profile_emails.get(str(profile.user_id))
            if profile_email and _normalize(author_email) == _normalize(profile_email):
                return profile
        
        # Priority 3: Match gitlab username
        if author_login and profile.gitlab_username:
            gitlab_user = profile.gitlab_username.lstrip("@")
            if _normalize(gitlab_user) == _normalize(author_login):
                return profile
        
        # Priority 4: Match by username
        if _normalize(profile.username) == _normalize(author_name):
            return profile
        if profile.gitlab_username:
            gitlab_user = profile.gitlab_username.lstrip("@")
            if _normalize(gitlab_user) == _normalize(author_name):
                return profile
        
        # Priority 5: Match by full name
        if _matches_name(author_name, profile.full_name):
            return profile
        if author_login and _normalize(profile.username) == _normalize(author_login):
            return profile
    return None


async def _get_workspace_member_profiles(
    db: AsyncSession, workspace_id: str
) -> list[Profile]:
    result = await db.execute(
        select(WorkspaceMember.user_id).where(
            WorkspaceMember.workspace_id == workspace_id
        )
    )
    member_ids = list(result.scalars().all())
    if not member_ids:
        return []
    profiles_result = await db.execute(
        select(Profile).where(Profile.user_id.in_(member_ids))
    )
    return profiles_result.scalars().all()


async def _get_profile_emails(db: AsyncSession, profiles: list[Profile]) -> dict[str, str]:
    """Get emails from auth_credentials for profiles.
    
    Returns dict mapping user_id (str) -> email.
    """
    if not profiles:
        return {}
    user_ids = [p.user_id for p in profiles]
    result = await db.execute(
        select(AuthCredentials.id, AuthCredentials.email).where(
            AuthCredentials.id.in_(user_ids)
        )
    )
    return {str(row.id): row.email for row in result.fetchall()}


async def _get_cached_summary(
    db: AsyncSession, workspace_id: uuid.UUID, target_date: date
) -> DailySummary | None:
    result = await db.execute(
        select(DailySummary)
        .where(DailySummary.date == target_date)
        .where(DailySummary.workspace_id == workspace_id)
    )
    return result.scalars().first()


async def _store_summary(
    db: AsyncSession,
    workspace_id: uuid.UUID,
    target_date: date,
    summary_data: dict,
    updated_at: datetime,
) -> None:
    stmt = (
        insert(DailySummary)
        .values(
            date=target_date,
            workspace_id=workspace_id,
            summary_data=summary_data,
            updated_at=updated_at,
        )
        .on_conflict_do_update(
            index_elements=[DailySummary.date, DailySummary.workspace_id],
            set_={"summary_data": summary_data, "updated_at": updated_at},
        )
    )
    await db.execute(stmt)
    await db.commit()


async def run_summarize_daily_work(
    db: AsyncSession,
    workspace_id: str,
    target_date: str | None,
    force: bool = False,
) -> EdgeSummarizeDailyWorkResponse:
    target_date = target_date or datetime.now(timezone.utc).date().isoformat()
    parsed_date = _parse_iso_date(target_date)
    try:
        workspace_uuid = uuid.UUID(workspace_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid workspace ID",
        ) from exc

    if not force:
        cached = await _get_cached_summary(db, workspace_uuid, parsed_date)
        if cached:
            summary_data = cached.summary_data or {}
            return EdgeSummarizeDailyWorkResponse(
                **summary_data,
                cached=True,
                updated_at=cached.updated_at.isoformat(),
            )

    profiles = await _get_workspace_member_profiles(db, workspace_id)
    if not profiles:
        updated_at = datetime.now(timezone.utc).isoformat()
        return EdgeSummarizeDailyWorkResponse(
            date=target_date,
            users=[],
            users_without_commits=[],
            unmatched_commits=[],
            cached=False,
            updated_at=updated_at,
        )

    # Get emails from auth_credentials for fallback matching
    profile_emails = await _get_profile_emails(db, profiles)

    git_service = GitProviderService(db)
    provider = await git_service.get_provider_config(workspace_id)

    commits = await _collect_commits(provider, target_date, profiles)

    user_commits_map: dict[str, list[CommitRecord]] = {}
    unmatched_commits: list[CommitRecord] = []

    for commit in commits:
        profile = _match_commit_to_profile(commit, profiles, profile_emails)
        if profile and profile.username:
            user_commits_map.setdefault(profile.username, []).append(commit)
        else:
            unmatched_commits.append(commit)

    profile_map = _map_profile_by_username(profiles)

    ai_client = AIClient(db)
    user_summaries: list[DailyUserSummary] = []

    for username, user_commits in user_commits_map.items():
        profile = profile_map.get(username)
        commits_text = "\n\n---\n\n".join(
            [
                (
                    f"[{commit.repo}/{commit.branch}] {commit.message}"
                    + (
                        f"\n\nИзменения в коде:\n{commit.diff}"
                        if commit.diff
                        else ""
                    )
                )
                for commit in user_commits
            ]
        )
        summary_text = "Не удалось сгенерировать суммаризацию"
        try:
            summary_text = await ai_client.chat(
                action_key=ACTION_KEY,
                workspace_id=workspace_uuid,
                messages=[
                    {
                        "role": "system",
                        "content": (
                            "Ты помощник менеджера проектов. Проанализируй список "
                            "коммитов разработчика за день, включая изменения в коде "
                            "(diff), и создай краткую суммаризацию (2-4 предложения) "
                            "на русском языке: что сделал разработчик, над какими "
                            "функциями/задачами работал, какие изменения внес в код. "
                            "Будь конкретным и информативным, упоминай технические детали."
                        ),
                    },
                    {
                        "role": "user",
                        "content": (
                            f"Коммиты разработчика {profile.full_name if profile else username} "
                            f"за {target_date}:\n\n{commits_text}"
                        ),
                    },
                ],
                max_tokens=MAX_TOKENS,
            )
        except HTTPException:
            pass
        except Exception:
            pass

        repos_touched = sorted({commit.repo for commit in user_commits})
        user_summaries.append(
            DailyUserSummary(
                username=username,
                full_name=profile.full_name if profile and profile.full_name else username,
                commits_count=len(user_commits),
                repos_touched=repos_touched,
                commits=[DailyCommit(**asdict(commit)) for commit in user_commits],
                summary=summary_text,
            )
        )

    user_summaries.sort(key=lambda item: item.commits_count, reverse=True)

    users_without_commits = [
        profile.username
        for profile in profiles
        if profile.username and profile.username not in user_commits_map
    ]

    response_data = {
        "date": target_date,
        "users": [summary.model_dump() for summary in user_summaries],
        "users_without_commits": users_without_commits,
        "unmatched_commits": [
            DailyCommit(**asdict(commit)).model_dump()
            for commit in unmatched_commits
        ],
    }
    updated_at = datetime.now(timezone.utc)

    await _store_summary(db, workspace_uuid, parsed_date, response_data, updated_at)

    return EdgeSummarizeDailyWorkResponse(
        **response_data,
        cached=False,
        updated_at=updated_at.isoformat(),
    )


@router.post(
    "/summarize-daily-work",
    response_model=EdgeSummarizeDailyWorkResponse,
)
async def summarize_daily_work(
    payload: EdgeSummarizeDailyWorkRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeSummarizeDailyWorkResponse:
    _, workspace_id = await _resolve_workspace_access(db, request, payload.workspace_id)
    return await run_summarize_daily_work(
        db=db,
        workspace_id=workspace_id,
        target_date=payload.date,
        force=payload.force,
    )
