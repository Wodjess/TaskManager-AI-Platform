"""
Edge function for estimating task completion time based on actual commits.

This module provides functionality to estimate time spent on a task by analyzing
commits made between started_at and completed_at timestamps.
"""
from __future__ import annotations

import asyncio
import logging
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.deps import get_db
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.profile import Profile
from app.db.models.task import Task
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.db.models.workspace_secret import WorkspaceSecret
from app.services.ai_client import AIClient
from app.services.git_providers import GitProviderService, GitProviderConfig

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/edge", tags=["edge-ai"])

ACTION_KEY = "task_completion_estimation"
MAX_TOKENS = 8000

PRIMARY_EXTENSIONS = [".sh", ".py", ".cs", ".js", ".jsx", ".bsl", ".swift", ".kt", ".xml", ".java"]
SECONDARY_EXTENSIONS = [".ts", ".tsx", ".json", ".yaml", ".yml", ".md", ".sql", ".html", ".css", ".scss"]
ALL_EXTENSIONS = PRIMARY_EXTENSIONS + SECONDARY_EXTENSIONS
MAX_LINES_SECONDARY = 100


class EstimateTaskCompletionRequest(BaseModel):
    task_id: str
    workspace_id: str | None = Field(default=None, alias="workspaceId")


class EstimateTaskCompletionResponse(BaseModel):
    success: bool
    estimated_hours: float | None = None
    reasoning: str | None = None
    relevant_commits_count: int | None = None
    total_commits_count: int | None = None
    error: str | None = None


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


def _truncate_patch(patch: str | None, filename: str) -> str:
    if not patch:
        return ""
    ext = filename[filename.rfind("."):].lower() if "." in filename else ""
    is_primary = ext in PRIMARY_EXTENSIONS
    lines = patch.split("\n")
    if is_primary:
        if len(lines) > 500:
            return "\n".join(lines[:500]) + "\n... (truncated, too large)"
        return patch
    if len(lines) > MAX_LINES_SECONDARY:
        return "\n".join(lines[:MAX_LINES_SECONDARY]) + f"\n... (truncated at {MAX_LINES_SECONDARY} lines)"
    return patch


def _extract_extension(filename: str) -> str:
    if "." not in filename:
        return ""
    return filename[filename.rfind("."):].lower()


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
    response = None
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


def _build_date_range_from_period(start_time: datetime, end_time: datetime) -> tuple[str, str]:
    return start_time.isoformat(), end_time.isoformat()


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


async def _get_commits_for_period_gitlab(
    client: httpx.AsyncClient,
    base_url: str,
    token: str,
    project_id: int,
    branch: str,
    start_time: datetime,
    end_time: datetime,
    author_username: str | None = None,
) -> list[dict]:
    start_str, end_str = _build_date_range_from_period(start_time, end_time)
    params = {
        "ref_name": branch,
        "since": start_str,
        "until": end_str,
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


async def _get_commits_for_period_github(
    client: httpx.AsyncClient,
    token: str,
    repo_full_name: str,
    branch: str,
    start_time: datetime,
    end_time: datetime,
) -> list[dict]:
    start_str, end_str = _build_date_range_from_period(start_time, end_time)
    response = await _fetch_with_retry(
        client,
        f"https://api.github.com/repos/{repo_full_name}/commits",
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github.v3+json",
        },
        params={
            "sha": branch,
            "since": start_str,
            "until": end_str,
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


async def _collect_commits_for_period(
    git_username: str,
    start_time: datetime,
    end_time: datetime,
    provider: GitProviderConfig,
    projects: list[dict],
    git_email: str | None = None,
) -> list[CommitData]:
    """Collect all commits from a user within a time period."""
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
                    branch_commits = await _get_commits_for_period_gitlab(
                        client,
                        provider.base_url or "",
                        provider.token,
                        project_id,
                        branch,
                        start_time,
                        end_time,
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
                        commits.append(
                            CommitData(
                                sha=sha,
                                message=commit.get("message") or "",
                                timestamp=commit.get("authored_date") or "",
                                repo=project.get("name") or "",
                                branch=branch,
                                stats=stats,
                                files=files,
                            )
                        )
        else:  # GitHub
            for project in projects:
                repo_full_name = project.get("full_name") or ""
                if not repo_full_name:
                    continue
                branches = await _get_project_branches_github(
                    client, provider.token, repo_full_name
                )
                for branch in branches:
                    branch_commits = await _get_commits_for_period_github(
                        client, provider.token, repo_full_name, branch, start_time, end_time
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
                        commits.append(
                            CommitData(
                                sha=sha,
                                message=commit_meta.get("message") or "",
                                timestamp=author_meta.get("date") or "",
                                repo=project.get("name") or "",
                                branch=branch,
                                stats=stats,
                                files=files,
                            )
                        )

    commits.sort(key=lambda item: _parse_commit_timestamp(item.timestamp))
    return commits


def _build_system_prompt() -> str:
    return """Ты эксперт по анализу рабочего времени разработчиков.

Твоя задача:
1. Отфильтровать коммиты, которые НЕ относятся к описанию задачи
2. Определить периоды, когда разработчик не работал (паузы > 45 минут между коммитами = перерыв)
3. Оценить реальное время работы над задачей

Учитывай:
- Время между коммитами (паузы > 45 мин = перерыв, вычитай это время)
- Сложность изменений в релевантных коммитах
- Качество кода (чем хуже код, тем быстрее он написан)
- Первый и последний коммит показывают период активной работы

Всегда отвечай валидным JSON."""


def _build_prompt(
    task: Task,
    commits: list[CommitData],
    started_at: datetime,
    completed_at: datetime,
) -> str:
    total_hours = (completed_at - started_at).total_seconds() / 3600
    
    commits_block = "\n".join(
        (
            f"\n--- КОММИТ {index + 1} ---\n"
            f"SHA: {commit.sha[:8]}\n"
            f"Время: {commit.timestamp}\n"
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
            for index, commit in enumerate(commits)
        )
    )

    return f"""Описание задачи:
{task.description or task.title}

Период выполнения:
Начало (нажал "Начать"): {started_at.isoformat()}
Завершение (нажал "Завершить"): {completed_at.isoformat()}
Общее время (wall clock): {total_hours:.1f} часов

Коммиты за этот период ({len(commits)} шт):
{commits_block}

ЗАДАЧА:
1. Определи, какие коммиты относятся к описанию задачи (релевантные)
2. Определи периоды перерывов (паузы между коммитами > 45 минут)
3. Оцени реальное время работы над задачей

Ответь в формате JSON:
{{
  "relevant_commits": ["sha1", "sha2"],  // SHA коммитов, относящихся к задаче
  "irrelevant_commits": ["sha3"],        // SHA нерелевантных коммитов
  "break_periods": [                     // Периоды перерывов
    {{"start": "ISO timestamp", "end": "ISO timestamp", "duration_hours": 1.5}}
  ],
  "estimated_hours": 4.5,                // Итоговая оценка реальных часов работы
  "reasoning": "Объяснение оценки на русском языке"
}}"""


def _parse_ai_response(payload: dict) -> tuple[float, str, int]:
    hours = payload.get("estimated_hours")
    if isinstance(hours, str):
        try:
            hours_value = float(hours.replace(",", "."))
        except ValueError:
            hours_value = None
    elif isinstance(hours, (int, float)):
        hours_value = float(hours)
    else:
        hours_value = None
    
    reasoning = payload.get("reasoning") or "Не удалось получить объяснение"
    relevant_commits = payload.get("relevant_commits") or []
    
    return hours_value, reasoning, len(relevant_commits)


async def _get_user_and_payload(db: AsyncSession, token: str) -> tuple[AuthCredentials, dict]:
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


async def estimate_task_from_commits(
    db: AsyncSession,
    task: Task,
    completed_at: datetime,
) -> tuple[float | None, str | None]:
    """
    Estimate time spent on a task based on commits made between started_at and completed_at.
    
    Returns:
        Tuple of (estimated_hours, reasoning)
    """
    logger.info("=" * 60)
    logger.info(f"[ESTIMATION START] Task ID: {task.id}")
    logger.info(f"[ESTIMATION] Task title: {task.title}")
    logger.info(f"[ESTIMATION] Task workspace_id: {task.workspace_id}")
    logger.info(f"[ESTIMATION] Task assigned_to: {task.assigned_to}")
    logger.info(f"[ESTIMATION] Task started_at: {task.started_at}")
    logger.info(f"[ESTIMATION] Task completed_at: {completed_at}")
    logger.info(f"[ESTIMATION] estimate_on_completion flag: {task.estimate_on_completion}")
    
    if not task.started_at or not task.assigned_to:
        reason = "Task has no started_at or assigned_to"
        logger.warning(f"[ESTIMATION SKIP] {reason}")
        logger.info("=" * 60)
        return None, reason
    
    # Get assignee's profile for git username
    logger.info(f"[ESTIMATION] Fetching profile for user_id: {task.assigned_to}")
    profile_result = await db.execute(
        select(Profile).where(Profile.user_id == task.assigned_to)
    )
    profile = profile_result.scalars().first()
    
    if not profile:
        reason = "Assignee profile not found"
        logger.warning(f"[ESTIMATION SKIP] {reason}")
        logger.info("=" * 60)
        return None, reason
    
    logger.info(f"[ESTIMATION] Profile found: id={profile.id}")
    logger.info(f"[ESTIMATION] Profile username: {profile.username}")
    logger.info(f"[ESTIMATION] Profile gitlab_username: {profile.gitlab_username}")
    logger.info(f"[ESTIMATION] Profile full_name: {profile.full_name}")
    
    # Fallback to username if gitlab_username is not set
    raw_git_username = profile.gitlab_username or profile.username
    if not raw_git_username:
        reason = "Assignee has no git username configured (neither gitlab_username nor username)"
        logger.warning(f"[ESTIMATION SKIP] {reason}")
        logger.info("=" * 60)
        return None, reason
    
    git_username = raw_git_username.lstrip("@")
    # If gitlab_username contains @, it's an email - use it directly
    # Otherwise fallback to auth_credentials email
    if profile.gitlab_username and "@" in profile.gitlab_username:
        profile_email = profile.gitlab_username
    else:
        # Get email from auth_credentials
        auth_result = await db.execute(
            select(AuthCredentials.email).where(AuthCredentials.id == profile.user_id)
        )
        auth_row = auth_result.first()
        profile_email = auth_row[0] if auth_row else None
    logger.info(f"[ESTIMATION] Using git_username: '{git_username}' (raw: '{raw_git_username}')")
    logger.info(f"[ESTIMATION] Using profile_email: '{profile_email}'")
    
    # Get git provider and projects
    logger.info(f"[ESTIMATION] Getting git provider for workspace: {task.workspace_id}")
    git_service = GitProviderService(db)
    try:
        provider, projects = await git_service.list_projects_for_commit_hours(
            str(task.workspace_id)
        )
        logger.info(f"[ESTIMATION] Git provider: {provider.provider if provider else 'None'}")
        logger.info(f"[ESTIMATION] Git provider base_url: {provider.base_url if provider else 'None'}")
        logger.info(f"[ESTIMATION] Found {len(projects) if projects else 0} projects")
        if projects:
            for p in projects[:5]:  # Log first 5 projects
                logger.info(f"[ESTIMATION]   - Project: {p.get('path_with_namespace', p.get('full_name', 'unknown'))}")
            if len(projects) > 5:
                logger.info(f"[ESTIMATION]   ... and {len(projects) - 5} more projects")
    except Exception as e:
        reason = f"Failed to get git provider: {str(e)}"
        logger.error(f"[ESTIMATION ERROR] {reason}")
        logger.exception(e)
        logger.info("=" * 60)
        return None, reason
    
    if not projects:
        reason = "No projects found in workspace"
        logger.warning(f"[ESTIMATION SKIP] {reason}")
        logger.info("=" * 60)
        return None, reason
    
    # Collect commits for the period
    logger.info(f"[ESTIMATION] Collecting commits for period: {task.started_at} to {completed_at}")
    commits = await _collect_commits_for_period(
        git_username,
        task.started_at,
        completed_at,
        provider,
        projects,
        profile_email,
    )
    
    logger.info(f"[ESTIMATION] Found {len(commits) if commits else 0} commits")
    if commits:
        for c in commits[:10]:  # Log first 10 commits
            sha_short = c.sha[:7] if c.sha else "unknown"
            message_preview = (c.message or "no message").replace("\n", " ")[:50]
            logger.info(
                f"[ESTIMATION]   - Commit: {sha_short} | {c.repo} ({c.branch}) | {c.timestamp} | {message_preview}"
            )
        if len(commits) > 10:
            logger.info(f"[ESTIMATION]   ... and {len(commits) - 10} more commits")
    
    if not commits:
        reason = "No commits found in the task period"
        logger.warning(f"[ESTIMATION SKIP] {reason}")
        logger.info("=" * 60)
        return None, reason
    
    # AI analysis
    logger.info(f"[ESTIMATION] Starting AI analysis with {len(commits)} commits")
    logger.info(f"[ESTIMATION] Action key: {ACTION_KEY}, Max tokens: {MAX_TOKENS}")
    client = AIClient(db)
    try:
        system_prompt = _build_system_prompt()
        user_prompt = _build_prompt(task, commits, task.started_at, completed_at)
        logger.info(f"[ESTIMATION] System prompt length: {len(system_prompt)} chars")
        logger.info(f"[ESTIMATION] User prompt length: {len(user_prompt)} chars")
        
        parsed_response, raw_response = await client.chat_json(
            action_key=ACTION_KEY,
            workspace_id=uuid.UUID(str(task.workspace_id)),
            messages=[
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            max_tokens=MAX_TOKENS,
        )
        
        logger.info(f"[ESTIMATION] AI response received")
        logger.info(f"[ESTIMATION] Parsed response: {parsed_response}")
        
        hours, reasoning, relevant_count = _parse_ai_response(parsed_response)
        
        logger.info(f"[ESTIMATION RESULT] Hours: {hours}")
        logger.info(f"[ESTIMATION RESULT] Reasoning: {reasoning}")
        logger.info(f"[ESTIMATION RESULT] Relevant commits: {relevant_count}")
        logger.info("=" * 60)
        
        return hours, reasoning
    except Exception as e:
        reason = f"AI analysis failed: {str(e)}"
        logger.error(f"[ESTIMATION ERROR] {reason}")
        logger.exception(e)
        logger.info("=" * 60)
        return None, reason


@router.post(
    "/estimate-task-completion",
    response_model=EstimateTaskCompletionResponse,
)
async def estimate_task_completion_endpoint(
    request: Request,
    body: EstimateTaskCompletionRequest,
    db: AsyncSession = Depends(get_db),
) -> EstimateTaskCompletionResponse:
    """Estimate task completion time based on commits."""
    auth_header = request.headers.get("Authorization") or ""
    if not auth_header.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized"
        )
    
    token = auth_header.removeprefix("Bearer ").strip()
    user, payload = await _get_user_and_payload(db, token)
    
    # Get task
    task = await db.get(Task, body.task_id)
    if not task:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Task not found"
        )
    
    workspace_id = body.workspace_id or str(task.workspace_id)
    
    # Verify user has access to workspace
    if not user.is_super_admin:
        membership = await WorkspaceMember.fetch_member(db, user.id, workspace_id)
        if not membership:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN, detail="Access denied"
            )
    
    # Use completed_at or current time
    completed_at = task.completed_at or datetime.now(timezone.utc)
    
    # If no started_at, we can't estimate
    if not task.started_at:
        return EstimateTaskCompletionResponse(
            success=False,
            error="Task has no started_at timestamp. Make sure the task was started before completion."
        )
    
    # Get assignee profile
    if not task.assigned_to:
        return EstimateTaskCompletionResponse(
            success=False,
            error="Task has no assignee"
        )
    
    profile_result = await db.execute(
        select(Profile).where(Profile.user_id == task.assigned_to)
    )
    profile = profile_result.scalars().first()
    if not profile or not profile.gitlab_username:
        return EstimateTaskCompletionResponse(
            success=False,
            error="Assignee has no git username configured"
        )
    
    git_username = profile.gitlab_username.lstrip("@")
    # If gitlab_username contains @, it's an email - use it directly
    # Otherwise fallback to auth_credentials email
    if "@" in profile.gitlab_username:
        profile_email = profile.gitlab_username
    else:
        auth_result = await db.execute(
            select(AuthCredentials.email).where(AuthCredentials.id == profile.user_id)
        )
        auth_row = auth_result.first()
        profile_email = auth_row[0] if auth_row else None
    
    # Get git provider and projects
    git_service = GitProviderService(db)
    try:
        provider, projects = await git_service.list_projects_for_commit_hours(workspace_id)
    except Exception as e:
        return EstimateTaskCompletionResponse(
            success=False,
            error=f"Failed to get git provider: {str(e)}"
        )
    
    if not projects:
        return EstimateTaskCompletionResponse(
            success=False,
            error="No projects found in workspace"
        )
    
    # Collect commits
    commits = await _collect_commits_for_period(
        git_username,
        task.started_at,
        completed_at,
        provider,
        projects,
        profile_email,
    )
    
    if not commits:
        return EstimateTaskCompletionResponse(
            success=False,
            total_commits_count=0,
            error="No commits found in the task period"
        )
    
    # AI analysis
    client = AIClient(db)
    try:
        parsed_response, _ = await client.chat_json(
            action_key=ACTION_KEY,
            workspace_id=uuid.UUID(workspace_id),
            messages=[
                {"role": "system", "content": _build_system_prompt()},
                {"role": "user", "content": _build_prompt(task, commits, task.started_at, completed_at)},
            ],
            max_tokens=MAX_TOKENS,
        )
        
        hours, reasoning, relevant_count = _parse_ai_response(parsed_response)
        
        if hours is not None:
            # Update task with estimated hours
            task.estimated_hours = hours
            await db.commit()
        
        return EstimateTaskCompletionResponse(
            success=hours is not None,
            estimated_hours=hours,
            reasoning=reasoning,
            relevant_commits_count=relevant_count,
            total_commits_count=len(commits),
            error=None if hours is not None else "Failed to parse AI response"
        )
    except Exception as e:
        return EstimateTaskCompletionResponse(
            success=False,
            total_commits_count=len(commits),
            error=f"AI analysis failed: {str(e)}"
        )
