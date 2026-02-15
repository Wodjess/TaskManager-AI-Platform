from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import uuid
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any

from sqlalchemy import delete, or_, select
from sqlalchemy.exc import ProgrammingError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.db.models.auth_credentials import AuthCredentials
from app.db.models.profile import Profile
from app.db.models.task import Task
from app.db.models.task_completion_context_artifact import TaskCompletionContextArtifact
from app.db.models.task_completion_estimation_commit import TaskCompletionEstimationCommit
from app.db.models.task_completion_estimation_job import TaskCompletionEstimationJob
from app.db.session import SessionLocal
from app.services.ai_client import AIClient
from app.services.git_providers import GitProviderService

logger = logging.getLogger(__name__)

ACTION_KEY = "task_completion_estimation"
ACTIVE_JOB_STATUSES = {"pending", "processing"}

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
ALL_EXTENSIONS = set(PRIMARY_EXTENSIONS + SECONDARY_EXTENSIONS)

STAGE_B_BATCH_SIZE = 8
STAGE_B_MAX_FILES_PER_COMMIT = 8
STAGE_B_MAX_PATCH_LINES_PRIMARY = 320
STAGE_B_MAX_PATCH_LINES_SECONDARY = 120
STAGE_B_MAX_PATCH_CHARS = 4200
STAGE_B_MAX_MESSAGE_CHARS = 420
STAGE_B_MAX_PROMPT_CHARS = 100000
STAGE_C_MAX_COMMITS_IN_PROMPT = 180
MODEL_RETRY_ATTEMPTS = 4
MODEL_RETRY_BASE_DELAY_SECONDS = 1.5


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _ensure_tz(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


def _parse_iso_datetime(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


def _extract_extension(filename: str) -> str:
    if "." not in filename:
        return ""
    return filename[filename.rfind(".") :].lower()


def _truncate_patch(patch: str | None, filename: str) -> str:
    if not patch:
        return ""
    lines = patch.split("\n")
    limit = STAGE_B_MAX_PATCH_LINES_PRIMARY if _extract_extension(filename) in PRIMARY_EXTENSIONS else STAGE_B_MAX_PATCH_LINES_SECONDARY
    if len(lines) > limit:
        text = "\n".join(lines[:limit]) + f"\n... (truncated at {limit} lines)"
    else:
        text = patch
    if len(text) > STAGE_B_MAX_PATCH_CHARS:
        text = text[:STAGE_B_MAX_PATCH_CHARS] + "\n... (truncated by chars)"
    return text


def _estimate_token_count(text: str) -> int:
    return max(1, len(text) // 4)


def _sanitize_text_for_postgres(text: str) -> str:
    if not text:
        return ""
    sanitized = text.replace("\x00", "")
    return sanitized.encode("utf-8", errors="replace").decode("utf-8")


def _is_missing_table_error(exc: Exception, table_name: str) -> bool:
    text = str(exc).lower()
    table = table_name.lower()
    return table in text and ("does not exist" in text or "undefined table" in text)


def _extract_json_payload(text: str) -> dict[str, Any] | None:
    stripped = (text or "").strip()
    if not stripped:
        return None

    try:
        payload = json.loads(stripped)
        if isinstance(payload, dict):
            return payload
    except json.JSONDecodeError:
        pass

    decoder = json.JSONDecoder()
    for idx, ch in enumerate(stripped):
        if ch != "{":
            continue
        try:
            payload, _ = decoder.raw_decode(stripped[idx:])
        except json.JSONDecodeError:
            continue
        if isinstance(payload, dict):
            return payload
    return None


def _matches_sha(expected_sha: str, candidate: str) -> bool:
    expected = (expected_sha or "").strip().lower()
    current = (candidate or "").strip().lower()
    if not expected or not current:
        return False
    return expected == current or expected.startswith(current) or current.startswith(expected)


def _normalize_relevance(value: str | None) -> str:
    raw = (value or "").strip().lower()
    if raw in {"full", "all", "100", "complete", "completed"}:
        return "full"
    if raw in {"none", "no", "0", "irrelevant", "skip"}:
        return "none"
    if raw in {"partial", "part", "mixed", "some"}:
        return "partial"
    if "full" in raw:
        return "full"
    if "part" in raw:
        return "partial"
    if "none" in raw or "irrelevant" in raw:
        return "none"
    return "none"


def _normalize_percent(relevance: str, value: Any) -> int:
    if relevance == "full":
        return 100
    if relevance == "none":
        return 0

    percent = 50
    if isinstance(value, int):
        percent = value
    elif isinstance(value, float):
        percent = int(round(value))
    elif isinstance(value, str):
        cleaned = value.replace("%", "").replace(",", ".").strip()
        try:
            percent = int(round(float(cleaned)))
        except ValueError:
            percent = 50

    percent = max(1, min(99, percent))
    return percent


def _build_stage_b_system_prompt() -> str:
    return (
        "Ты анализируешь коммиты разработчика для оценки времени по конкретной задаче. "
        "Для каждого коммита определи релевантность к задаче. "
        "Возвращай ТОЛЬКО валидный JSON без markdown."
    )


def _build_stage_b_prompt(task: Task, batch: list[dict[str, Any]]) -> str:
    task_text = (task.description or task.title or "").strip()
    rows: list[str] = []
    for index, item in enumerate(batch, start=1):
        files_lines = "\n".join(item.get("files_lines") or [])
        block = (
            f"\n--- COMMIT {index} ---\n"
            f"sha: {item['sha']}\n"
            f"repo: {item['repo']}\n"
            f"branch: {item['branch']}\n"
            f"timestamp: {item['timestamp']}\n"
            f"message: {item['message']}\n"
            f"stats: +{item['additions']} -{item['deletions']} files={item['changed_files']}\n"
            f"files:\n{files_lines}\n"
        )
        rows.append(block)

    commits_block = "\n".join(rows)
    prompt = (
        f"ЗАДАЧА:\n{task_text}\n\n"
        "Определи вклад каждого коммита в выполнение задачи.\n"
        "Классы:\n"
        "- full: коммит в основном про задачу (обычно 80-100%)\n"
        "- partial: коммит частично про задачу\n"
        "- none: коммит не относится к задаче\n\n"
        f"КОММИТЫ ({len(batch)}):\n"
        f"{commits_block}\n"
        "Ответь JSON формата:\n"
        "{\n"
        "  \"classifications\": [\n"
        "    {\"sha\": \"...\", \"relevance\": \"full|partial|none\", \"percent\": 0-100, \"reason\": \"кратко\"}\n"
        "  ]\n"
        "}"
    )

    if len(prompt) <= STAGE_B_MAX_PROMPT_CHARS:
        return prompt
    head = prompt[: int(STAGE_B_MAX_PROMPT_CHARS * 0.7)]
    tail = prompt[-int(STAGE_B_MAX_PROMPT_CHARS * 0.3) :]
    return head + "\n\n... [prompt truncated for size] ...\n\n" + tail


def _build_stage_c_system_prompt() -> str:
    return (
        "Ты оцениваешь фактические часы работы по уже отфильтрованным релевантным коммитам. "
        "Отвечай только валидным JSON без markdown."
    )


def _build_stage_c_prompt(
    task: Task,
    started_at: datetime,
    completed_at: datetime,
    deterministic_hours: float,
    relevant_items: list[dict[str, Any]],
) -> str:
    wall_clock_hours = max(0.0, (completed_at - started_at).total_seconds() / 3600)
    rows: list[str] = []
    for index, item in enumerate(relevant_items[:STAGE_C_MAX_COMMITS_IN_PROMPT], start=1):
        rows.append(
            (
                f"{index}. sha={item['sha']} repo={item['repo']} branch={item['branch']} "
                f"time={item['timestamp']} relevance={item['relevance']}:{item['percent']}% "
                f"stats=+{item['additions']}/-{item['deletions']}/files:{item['changed_files']} "
                f"message={item['message']}"
            )
        )

    relevant_block = "\n".join(rows)
    completion_context = ""
    if isinstance(task.ai_reasoning_summary, dict):
        completion_context = json.dumps(task.ai_reasoning_summary, ensure_ascii=False)
    elif task.ai_reasoning_summary:
        completion_context = str(task.ai_reasoning_summary)

    return (
        "Описание задачи:\n"
        f"{(task.description or task.title or '').strip()}\n\n"
        "Контекст сдачи задачи (если есть):\n"
        f"{completion_context or '—'}\n\n"
        "Период выполнения:\n"
        f"- started_at: {started_at.isoformat()}\n"
        f"- completed_at: {completed_at.isoformat()}\n"
        f"- wall_clock_hours: {wall_clock_hours:.2f}\n\n"
        "Релевантные коммиты (после Stage B):\n"
        f"{relevant_block}\n\n"
        f"Детерминированный baseline: {deterministic_hours:.2f} часов\n\n"
        "Верни JSON:\n"
        "{\n"
        '  "estimated_hours": <number>,\n'
        '  "confidence": <0..100>,\n'
        '  "reasoning": "краткое объяснение на русском"\n'
        "}"
    )


async def _persist_context_artifact(
    db: AsyncSession,
    *,
    job: TaskCompletionEstimationJob,
    stage_label: str,
    iteration: int,
    payload_text: str,
    summary_text: str,
) -> None:
    clean_payload_text = _sanitize_text_for_postgres(payload_text)
    if not clean_payload_text:
        return
    clean_summary_text = _sanitize_text_for_postgres(summary_text)
    payload_hash = hashlib.sha256(
        clean_payload_text.encode("utf-8", errors="replace")
    ).hexdigest()
    artifact = TaskCompletionContextArtifact(
        job_id=job.id,
        workspace_id=job.workspace_id,
        stage_label=stage_label,
        iteration=iteration,
        payload_sha256=payload_hash,
        payload_text=clean_payload_text,
        payload_chars=len(clean_payload_text),
        summary_text=clean_summary_text,
    )
    db.add(artifact)


async def _resolve_assignee_identity(
    db: AsyncSession,
    assigned_to: uuid.UUID,
) -> tuple[str | None, str | None]:
    profile_result = await db.execute(select(Profile).where(Profile.user_id == assigned_to))
    profile = profile_result.scalars().first()
    if not profile:
        return None, None

    username = (profile.gitlab_username or profile.username or "").strip()
    if username.startswith("@"):
        username = username[1:]

    if profile.gitlab_username and "@" in profile.gitlab_username:
        return username or profile.gitlab_username, profile.gitlab_username

    auth_result = await db.execute(
        select(AuthCredentials.email).where(AuthCredentials.id == profile.user_id)
    )
    auth_row = auth_result.first()
    email = auth_row[0] if auth_row else None
    return username or email, email


async def enqueue_task_completion_estimation(
    db: AsyncSession,
    *,
    task: Task,
    workspace_id: str,
    requested_by_user_id: uuid.UUID | None,
    force: bool = False,
    trigger_source: str = "manual",
) -> tuple[TaskCompletionEstimationJob | None, bool]:
    if not task.started_at or not task.assigned_to:
        return None, False

    try:
        workspace_uuid = uuid.UUID(workspace_id)
    except ValueError:
        return None, False

    started_snapshot = _ensure_tz(task.started_at)
    completed_snapshot = _ensure_tz(task.completed_at) or _utc_now()
    if started_snapshot is None:
        return None, False

    git_username, _ = await _resolve_assignee_identity(db, task.assigned_to)
    if not git_username:
        return None, False

    if not force and trigger_source != "manual" and task.estimated_hours is not None:
        return None, False

    try:
        active_job_result = await db.execute(
            select(TaskCompletionEstimationJob)
            .where(TaskCompletionEstimationJob.task_id == task.id)
            .where(TaskCompletionEstimationJob.status.in_(ACTIVE_JOB_STATUSES))
            .order_by(TaskCompletionEstimationJob.created_at.desc())
        )
        active_job = active_job_result.scalars().first()
        if active_job:
            return active_job, False

        job = TaskCompletionEstimationJob(
            task_id=task.id,
            workspace_id=workspace_uuid,
            requested_by_user_id=requested_by_user_id,
            assignee_git_username=git_username,
            trigger_source=trigger_source,
            status="pending",
            stage="queued",
            progress=0,
            started_at_snapshot=started_snapshot,
            completed_at_snapshot=completed_snapshot,
        )
        db.add(job)
        await db.commit()
        await db.refresh(job)
        return job, True
    except ProgrammingError as exc:
        await db.rollback()
        if _is_missing_table_error(exc, "task_completion_estimation_jobs"):
            logger.warning(
                "Task completion estimation tables are missing. "
                "Apply DB migration before enabling this feature."
            )
            return None, False
        raise


async def _collect_commits_for_period(
    db: AsyncSession,
    job: TaskCompletionEstimationJob,
    task: Task,
) -> list[dict[str, Any]]:
    git_service = GitProviderService(db)
    _, projects = await git_service.list_projects_for_commit_hours(str(job.workspace_id))
    if not projects:
        return []

    author_candidates = [job.assignee_git_username]
    if task.assigned_to:
        _, fallback_email = await _resolve_assignee_identity(db, task.assigned_to)
        if fallback_email and fallback_email not in author_candidates:
            author_candidates.append(fallback_email)

    start_iso = job.started_at_snapshot.isoformat()
    end_limit = job.completed_at_snapshot

    commits_by_key: dict[tuple[str, str], dict[str, Any]] = {}

    for project in projects:
        repo_name = (
            project.get("path_with_namespace")
            or project.get("full_name")
            or project.get("name")
            or ""
        )
        if not repo_name:
            continue

        default_branch = project.get("default_branch") or "main"
        try:
            _, branches_payload = await git_service.list_branches_edge(str(job.workspace_id), repo_name)
            branches = [item.get("name") for item in branches_payload if item.get("name")]
        except Exception as exc:
            logger.warning("Failed to load branches for %s: %s", repo_name, exc)
            branches = []

        if not branches:
            branches = [default_branch]

        for branch in branches:
            for author in author_candidates:
                try:
                    _, commits = await git_service.list_commits_since_edge(
                        str(job.workspace_id),
                        repo_name,
                        branch,
                        start_iso,
                        author,
                    )
                except Exception as exc:
                    logger.warning(
                        "Failed to load commits for repo=%s branch=%s author=%s: %s",
                        repo_name,
                        branch,
                        author,
                        exc,
                    )
                    continue

                for commit in commits:
                    sha = (commit.get("sha") or "").strip()
                    if not sha:
                        continue
                    commit_ts = _parse_iso_datetime(commit.get("date"))
                    if not commit_ts:
                        continue
                    if commit_ts > end_limit:
                        continue

                    key = (repo_name, sha)
                    existing = commits_by_key.get(key)
                    candidate = {
                        "repo": repo_name,
                        "branch": branch,
                        "sha": sha,
                        "message": commit.get("message") or "",
                        "timestamp": commit_ts,
                    }
                    if not existing or commit_ts > existing["timestamp"]:
                        commits_by_key[key] = candidate

    result = sorted(commits_by_key.values(), key=lambda item: item["timestamp"])
    return result


async def _stage_a_collect_and_store(
    db: AsyncSession,
    job: TaskCompletionEstimationJob,
    task: Task,
) -> None:
    now = _utc_now()
    job.status = "processing"
    job.stage = "stage_a"
    job.progress = 5
    job.updated_at = now
    await db.commit()

    commits = await _collect_commits_for_period(db, job, task)

    await db.execute(
        delete(TaskCompletionEstimationCommit).where(TaskCompletionEstimationCommit.job_id == job.id)
    )

    git_service = GitProviderService(db)
    total = len(commits)
    for index, commit in enumerate(commits, start=1):
        files_preview: list[dict[str, Any]] = []
        changed_files = 0
        try:
            commit_files = await git_service.list_commit_files_basic(
                str(job.workspace_id),
                commit["repo"],
                commit["sha"],
            )
            changed_files = len(commit_files)
            for file_item in commit_files[:25]:
                filename = file_item.get("filename") or ""
                if _extract_extension(filename) not in ALL_EXTENSIONS:
                    continue
                files_preview.append(
                    {
                        "filename": filename,
                        "status": file_item.get("status") or "modified",
                    }
                )
        except Exception as exc:
            logger.warning(
                "Failed to load file preview for %s/%s: %s",
                commit["repo"],
                commit["sha"],
                exc,
            )

        row = TaskCompletionEstimationCommit(
            job_id=job.id,
            workspace_id=job.workspace_id,
            repo=commit["repo"],
            branch=commit["branch"],
            commit_sha=commit["sha"],
            commit_message=(commit["message"] or "")[:5000],
            commit_timestamp=commit["timestamp"],
            meta={"changed_files": changed_files, "additions": 0, "deletions": 0},
            files_preview=files_preview,
        )
        db.add(row)

        if index % 10 == 0:
            job.progress = min(28, 6 + int((index / max(total, 1)) * 22))
            job.updated_at = _utc_now()
            await db.flush()
            await db.commit()

    job.total_commits = total
    job.processed_commits = 0
    job.relevant_commits = 0
    job.progress = 30
    job.updated_at = _utc_now()
    await db.commit()


async def _ensure_commit_details(
    db: AsyncSession,
    job: TaskCompletionEstimationJob,
    commit_row: TaskCompletionEstimationCommit,
) -> dict[str, Any]:
    existing = commit_row.details if isinstance(commit_row.details, dict) else None
    if existing:
        return existing

    git_service = GitProviderService(db)
    details: dict[str, Any] = {
        "files": [],
        "stats": {
            "additions": 0,
            "deletions": 0,
            "changed_files": 0,
        },
    }

    try:
        payload = await git_service.get_commit_files_full(
            str(job.workspace_id),
            commit_row.repo,
            commit_row.commit_sha,
            commit_row.branch,
        )
        files = payload.get("files") or []
        details["stats"]["changed_files"] = len(files)

        additions = 0
        deletions = 0
        file_entries: list[dict[str, Any]] = []
        for file_item in files:
            filename = file_item.get("filename") or ""
            if _extract_extension(filename) not in ALL_EXTENSIONS:
                continue

            file_additions = int(file_item.get("additions") or 0)
            file_deletions = int(file_item.get("deletions") or 0)
            additions += file_additions
            deletions += file_deletions

            if len(file_entries) >= STAGE_B_MAX_FILES_PER_COMMIT:
                continue

            patch = _truncate_patch(file_item.get("patch"), filename)
            file_entries.append(
                {
                    "filename": filename,
                    "status": file_item.get("status") or "modified",
                    "additions": file_additions,
                    "deletions": file_deletions,
                    "patch": patch,
                }
            )

        details["files"] = file_entries
        details["stats"]["additions"] = additions
        details["stats"]["deletions"] = deletions
    except Exception as exc:
        logger.warning(
            "Failed to load commit details repo=%s sha=%s: %s",
            commit_row.repo,
            commit_row.commit_sha,
            exc,
        )

    commit_row.details = details
    flag_modified(commit_row, "details")

    meta = dict(commit_row.meta or {})
    meta["changed_files"] = details.get("stats", {}).get("changed_files", 0)
    meta["additions"] = details.get("stats", {}).get("additions", 0)
    meta["deletions"] = details.get("stats", {}).get("deletions", 0)
    commit_row.meta = meta
    flag_modified(commit_row, "meta")
    commit_row.updated_at = _utc_now()
    await db.flush()
    return details


def _build_batch_rows_for_prompt(
    commit_rows: list[TaskCompletionEstimationCommit],
) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for row in commit_rows:
        details = row.details if isinstance(row.details, dict) else {}
        stats = details.get("stats") if isinstance(details.get("stats"), dict) else {}
        files = details.get("files") if isinstance(details.get("files"), list) else []

        files_lines: list[str] = []
        for file_item in files:
            if not isinstance(file_item, dict):
                continue
            filename = str(file_item.get("filename") or "")
            status = str(file_item.get("status") or "modified")
            additions = int(file_item.get("additions") or 0)
            deletions = int(file_item.get("deletions") or 0)
            patch = str(file_item.get("patch") or "").strip()
            line = f"- {filename} ({status}) +{additions} -{deletions}"
            if patch:
                line += f"\n```diff\n{patch}\n```"
            files_lines.append(line)

        if not files_lines:
            preview = row.files_preview if isinstance(row.files_preview, list) else []
            for file_item in preview[:STAGE_B_MAX_FILES_PER_COMMIT]:
                if not isinstance(file_item, dict):
                    continue
                filename = str(file_item.get("filename") or "")
                status = str(file_item.get("status") or "modified")
                files_lines.append(f"- {filename} ({status})")

        rows.append(
            {
                "sha": row.commit_sha,
                "repo": row.repo,
                "branch": row.branch,
                "timestamp": row.commit_timestamp.isoformat() if row.commit_timestamp else "",
                "message": (row.commit_message or "")[:STAGE_B_MAX_MESSAGE_CHARS],
                "additions": int(stats.get("additions") or 0),
                "deletions": int(stats.get("deletions") or 0),
                "changed_files": int(stats.get("changed_files") or 0),
                "files_lines": files_lines,
            }
        )
    return rows


def _apply_stage_b_classifications(
    payload: dict[str, Any] | None,
    rows: list[TaskCompletionEstimationCommit],
) -> None:
    items = payload.get("classifications") if isinstance(payload, dict) else None
    if not isinstance(items, list):
        items = []

    for row in rows:
        match: dict[str, Any] | None = None
        for item in items:
            if not isinstance(item, dict):
                continue
            sha_value = str(item.get("sha") or "")
            if _matches_sha(row.commit_sha, sha_value):
                match = item
                break

        if match is None:
            row.relevance = "none"
            row.relevance_percent = 0
            row.relevance_reasoning = "No classification returned by model"
            row.updated_at = _utc_now()
            continue

        relevance = _normalize_relevance(match.get("relevance"))
        percent = _normalize_percent(relevance, match.get("percent"))
        reason = str(match.get("reason") or "")[:1000]

        row.relevance = relevance
        row.relevance_percent = percent
        row.relevance_reasoning = reason
        row.updated_at = _utc_now()


def _compute_deterministic_hours(relevant_commits: list[TaskCompletionEstimationCommit]) -> float:
    if not relevant_commits:
        return 0.0

    sorted_commits = sorted(
        relevant_commits,
        key=lambda item: item.commit_timestamp or datetime.min.replace(tzinfo=timezone.utc),
    )

    weighted_additions = 0.0
    weighted_deletions = 0.0
    weighted_files = 0.0
    weighted_commits = 0.0

    for item in sorted_commits:
        weight = max(0.0, min(1.0, (item.relevance_percent or 0) / 100.0))
        details = item.details if isinstance(item.details, dict) else {}
        stats = details.get("stats") if isinstance(details.get("stats"), dict) else {}
        weighted_additions += weight * float(stats.get("additions") or 0)
        weighted_deletions += weight * float(stats.get("deletions") or 0)
        weighted_files += weight * float(stats.get("changed_files") or 0)
        weighted_commits += weight

    timestamps = [item.commit_timestamp for item in sorted_commits if item.commit_timestamp]
    active_minutes = 30.0
    if len(timestamps) == 1:
        active_minutes += 20.0
    elif len(timestamps) > 1:
        for left, right in zip(timestamps, timestamps[1:]):
            gap = max(0.0, (right - left).total_seconds() / 60.0)
            active_minutes += max(5.0, min(45.0, gap))

    complexity = 0.8
    complexity += min(1.8, (weighted_additions + weighted_deletions) / 2000.0)
    complexity += min(0.7, weighted_files / 60.0)
    complexity += min(0.5, weighted_commits / 30.0)

    hours = max(0.5, (active_minutes / 60.0) * complexity)
    return round(hours, 2)


async def _stage_b_classify_commits(
    db: AsyncSession,
    job: TaskCompletionEstimationJob,
    task: Task,
) -> None:
    job.stage = "stage_b"
    job.progress = max(job.progress, 32)
    job.updated_at = _utc_now()
    await db.commit()

    result = await db.execute(
        select(TaskCompletionEstimationCommit)
        .where(TaskCompletionEstimationCommit.job_id == job.id)
        .order_by(TaskCompletionEstimationCommit.commit_timestamp.asc().nullsfirst())
    )
    rows = list(result.scalars().all())

    if not rows:
        job.processed_commits = 0
        job.relevant_commits = 0
        job.progress = 72
        job.updated_at = _utc_now()
        await db.commit()
        return

    client = AIClient(db)
    total = len(rows)

    for batch_index in range(0, total, STAGE_B_BATCH_SIZE):
        batch_rows = rows[batch_index : batch_index + STAGE_B_BATCH_SIZE]
        for item in batch_rows:
            await _ensure_commit_details(db, job, item)

        prompt_rows = _build_batch_rows_for_prompt(batch_rows)
        user_prompt = _build_stage_b_prompt(task, prompt_rows)

        await _persist_context_artifact(
            db,
            job=job,
            stage_label="stage_b_prompt",
            iteration=(batch_index // STAGE_B_BATCH_SIZE) + 1,
            payload_text=user_prompt,
            summary_text=(user_prompt[:280] + "...") if len(user_prompt) > 280 else user_prompt,
        )
        await db.flush()

        parsed_payload: dict[str, Any] | None = None
        raw_answer = ""
        for attempt in range(1, MODEL_RETRY_ATTEMPTS + 1):
            try:
                raw_answer = await client.chat(
                    action_key=ACTION_KEY,
                    workspace_id=job.workspace_id,
                    messages=[
                        {"role": "system", "content": _build_stage_b_system_prompt()},
                        {"role": "user", "content": user_prompt},
                    ],
                    max_tokens=2500,
                )
            except Exception as exc:
                logger.warning(
                    "Stage B model call failed (job=%s, attempt=%s/%s): %s",
                    job.id,
                    attempt,
                    MODEL_RETRY_ATTEMPTS,
                    exc,
                )
                if attempt < MODEL_RETRY_ATTEMPTS:
                    await asyncio.sleep(MODEL_RETRY_BASE_DELAY_SECONDS * attempt)
                continue
            parsed_payload = _extract_json_payload(raw_answer)
            if parsed_payload is not None:
                break
            if attempt < MODEL_RETRY_ATTEMPTS:
                await asyncio.sleep(MODEL_RETRY_BASE_DELAY_SECONDS * attempt)

        if raw_answer:
            await _persist_context_artifact(
                db,
                job=job,
                stage_label="stage_b_response",
                iteration=(batch_index // STAGE_B_BATCH_SIZE) + 1,
                payload_text=raw_answer,
                summary_text=(raw_answer[:280] + "...") if len(raw_answer) > 280 else raw_answer,
            )

        _apply_stage_b_classifications(parsed_payload, batch_rows)

        processed = min(total, batch_index + len(batch_rows))
        relevant_count = sum(1 for item in rows if (item.relevance_percent or 0) > 0)
        job.processed_commits = processed
        job.relevant_commits = relevant_count

        progress_fraction = processed / max(total, 1)
        job.progress = min(75, 35 + int(progress_fraction * 40))
        job.updated_at = _utc_now()
        await db.commit()


async def _stage_c_finalize(
    db: AsyncSession,
    job: TaskCompletionEstimationJob,
    task: Task,
) -> None:
    job.stage = "stage_c"
    job.progress = max(job.progress, 78)
    job.updated_at = _utc_now()
    await db.commit()

    result = await db.execute(
        select(TaskCompletionEstimationCommit)
        .where(TaskCompletionEstimationCommit.job_id == job.id)
        .order_by(TaskCompletionEstimationCommit.commit_timestamp.asc().nullsfirst())
    )
    rows = list(result.scalars().all())

    relevant_rows = [item for item in rows if (item.relevance_percent or 0) > 0]
    deterministic_hours = _compute_deterministic_hours(relevant_rows)

    wall_clock_hours = max(
        0.0,
        (job.completed_at_snapshot - job.started_at_snapshot).total_seconds() / 3600,
    )

    if not relevant_rows:
        estimated_hours = 0.0
        reasoning = "За период задачи релевантные коммиты не обнаружены."
        confidence = 70
    else:
        relevant_payload: list[dict[str, Any]] = []
        for item in relevant_rows:
            details = item.details if isinstance(item.details, dict) else {}
            stats = details.get("stats") if isinstance(details.get("stats"), dict) else {}
            relevant_payload.append(
                {
                    "sha": item.commit_sha,
                    "repo": item.repo,
                    "branch": item.branch,
                    "timestamp": item.commit_timestamp.isoformat() if item.commit_timestamp else "",
                    "relevance": item.relevance or "partial",
                    "percent": int(item.relevance_percent or 0),
                    "additions": int(stats.get("additions") or 0),
                    "deletions": int(stats.get("deletions") or 0),
                    "changed_files": int(stats.get("changed_files") or 0),
                    "message": (item.commit_message or "")[:140],
                }
            )

        user_prompt = _build_stage_c_prompt(
            task,
            job.started_at_snapshot,
            job.completed_at_snapshot,
            deterministic_hours,
            relevant_payload,
        )

        await _persist_context_artifact(
            db,
            job=job,
            stage_label="stage_c_prompt",
            iteration=1,
            payload_text=user_prompt,
            summary_text=f"tokens_est={_estimate_token_count(user_prompt)}",
        )

        client = AIClient(db)
        raw_answer = ""
        parsed_payload: dict[str, Any] | None = None
        for attempt in range(1, MODEL_RETRY_ATTEMPTS + 1):
            try:
                raw_answer = await client.chat(
                    action_key=ACTION_KEY,
                    workspace_id=job.workspace_id,
                    messages=[
                        {"role": "system", "content": _build_stage_c_system_prompt()},
                        {"role": "user", "content": user_prompt},
                    ],
                    max_tokens=18000,
                )
            except Exception as exc:
                logger.warning(
                    "Stage C model call failed (job=%s, attempt=%s/%s): %s",
                    job.id,
                    attempt,
                    MODEL_RETRY_ATTEMPTS,
                    exc,
                )
                if attempt < MODEL_RETRY_ATTEMPTS:
                    await asyncio.sleep(MODEL_RETRY_BASE_DELAY_SECONDS * attempt)
                continue
            parsed_payload = _extract_json_payload(raw_answer)
            if parsed_payload is not None:
                break
            if attempt < MODEL_RETRY_ATTEMPTS:
                await asyncio.sleep(MODEL_RETRY_BASE_DELAY_SECONDS * attempt)

        if raw_answer:
            await _persist_context_artifact(
                db,
                job=job,
                stage_label="stage_c_response",
                iteration=1,
                payload_text=raw_answer,
                summary_text=(raw_answer[:280] + "...") if len(raw_answer) > 280 else raw_answer,
            )

        if parsed_payload is not None:
            raw_hours = parsed_payload.get("estimated_hours")
            if isinstance(raw_hours, str):
                try:
                    raw_hours = float(raw_hours.replace(",", "."))
                except ValueError:
                    raw_hours = deterministic_hours
            elif isinstance(raw_hours, (int, float)):
                raw_hours = float(raw_hours)
            else:
                raw_hours = deterministic_hours

            estimated_hours = max(0.0, float(raw_hours))
            confidence_raw = parsed_payload.get("confidence")
            if isinstance(confidence_raw, str):
                try:
                    confidence_raw = int(float(confidence_raw.replace(",", ".")))
                except ValueError:
                    confidence_raw = 70
            confidence = int(confidence_raw) if isinstance(confidence_raw, (int, float)) else 70
            confidence = max(0, min(100, confidence))
            reasoning = str(parsed_payload.get("reasoning") or "Оценка выполнена по релевантным коммитам")
        else:
            estimated_hours = deterministic_hours
            confidence = 65
            reasoning = (
                "Модель не вернула валидный JSON, использована детерминированная оценка "
                "по релевантным коммитам и промежуткам активности."
            )

    if wall_clock_hours > 0:
        estimated_hours = min(estimated_hours, wall_clock_hours)
    estimated_hours = round(estimated_hours, 2)

    relevant_breakdown = [
        {
            "sha": row.commit_sha,
            "repo": row.repo,
            "branch": row.branch,
            "relevance": row.relevance,
            "percent": int(row.relevance_percent or 0),
            "reason": row.relevance_reasoning or "",
        }
        for row in relevant_rows
    ]

    job.result = {
        "estimated_hours": estimated_hours,
        "confidence": confidence,
        "reasoning": reasoning,
        "deterministic_hours": deterministic_hours,
        "wall_clock_hours": round(wall_clock_hours, 2),
        "total_commits": len(rows),
        "relevant_commits": len(relevant_rows),
        "relevant_breakdown": relevant_breakdown,
    }
    flag_modified(job, "result")

    job.processed_commits = len(rows)
    job.relevant_commits = len(relevant_rows)
    job.progress = 96
    job.updated_at = _utc_now()
    await db.commit()

    # Persist final estimate to task if task is still completed.
    fresh_task = await db.get(Task, job.task_id)
    if fresh_task and fresh_task.status == "completed":
        fresh_task.estimated_hours = Decimal(str(estimated_hours))
        fresh_task.updated_at = _utc_now()
        await db.commit()


async def run_task_completion_estimation_job(
    job_id: str | uuid.UUID,
    workspace_id: str,
) -> None:
    try:
        job_uuid = uuid.UUID(str(job_id))
        _ = uuid.UUID(str(workspace_id))
    except ValueError:
        logger.warning("Invalid task completion estimation identifiers: job=%s workspace=%s", job_id, workspace_id)
        return

    async with SessionLocal() as db:
        try:
            job = await db.get(TaskCompletionEstimationJob, job_uuid)
        except ProgrammingError as exc:
            if _is_missing_table_error(exc, "task_completion_estimation_jobs"):
                logger.warning(
                    "Skipping task completion estimation job %s because migration is not applied",
                    job_uuid,
                )
                return
            raise

        if not job:
            return

        if str(job.workspace_id) != str(workspace_id):
            logger.warning(
                "Workspace mismatch for task completion estimation job %s: got=%s expected=%s",
                job_uuid,
                workspace_id,
                job.workspace_id,
            )
            return

        if job.status == "processing":
            return
        if job.status == "completed":
            return

        task = await db.get(Task, job.task_id)
        if not task:
            job.status = "failed"
            job.error_message = "Task not found"
            job.updated_at = _utc_now()
            job.completed_at = _utc_now()
            await db.commit()
            return

        job.status = "processing"
        job.stage = "stage_a"
        job.progress = max(1, job.progress)
        job.error_message = None
        job.updated_at = _utc_now()
        await db.commit()

        try:
            await _stage_a_collect_and_store(db, job, task)
            await _stage_b_classify_commits(db, job, task)
            await _stage_c_finalize(db, job, task)

            job.status = "completed"
            job.stage = "completed"
            job.progress = 100
            job.completed_at = _utc_now()
            job.updated_at = _utc_now()
            await db.commit()
        except Exception as exc:
            logger.exception("Task completion estimation job failed: %s", exc)
            await db.rollback()
            job.status = "failed"
            job.stage = "failed"
            job.error_message = f"{type(exc).__name__}: {exc}" if str(exc) else type(exc).__name__
            job.completed_at = _utc_now()
            job.updated_at = _utc_now()
            await db.commit()


async def cleanup_stale_task_completion_jobs() -> int:
    async with SessionLocal() as session:
        try:
            result = await session.execute(
                select(TaskCompletionEstimationJob).where(
                    or_(
                        TaskCompletionEstimationJob.status == "pending",
                        TaskCompletionEstimationJob.status == "processing",
                    )
                )
            )
            jobs = list(result.scalars().all())
            if not jobs:
                return 0

            now = _utc_now()
            for job in jobs:
                job.status = "failed"
                job.stage = "failed"
                job.error_message = "Job interrupted by server restart"
                job.updated_at = now
                job.completed_at = now

            await session.commit()
            return len(jobs)
        except ProgrammingError as exc:
            await session.rollback()
            if _is_missing_table_error(exc, "task_completion_estimation_jobs"):
                logger.warning(
                    "Skipping stale task completion cleanup: table task_completion_estimation_jobs does not exist"
                )
                return 0
            raise
