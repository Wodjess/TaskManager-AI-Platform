from __future__ import annotations

import base64
import io
import json
import os
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Request, UploadFile, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.file_upload_job import FileUploadJob
from app.db.models.profile import Profile
from app.db.models.task import Task
from app.db.models.workspace_member import WorkspaceMember
from app.db.session import SessionLocal
from app.schemas.edge_file_upload import (
    EdgeCheckFileUploadRequest,
    EdgeCheckFileUploadResponse,
    EdgeStartFileUploadResponse,
    FileUploadResult,
)
from app.services.ai_client import AIClient
from app.services.git_providers import GitProviderService

router = APIRouter(prefix="/edge", tags=["edge-file-upload"])

ACTION_KEY = "file_upload_verification"
MAX_FILES = 10
MAX_FILE_SIZE = 50 * 1024 * 1024  # 50MB
COOLDOWN_MINUTES = 30
OFFICE_EXTENSIONS = {".pdf", ".docx", ".xlsx", ".xls"}
MAX_OFFICE_CONTENT_LENGTH = 8000


def _parse_pdf(content: bytes) -> str:
    """Extract text from PDF file."""
    try:
        from pypdf import PdfReader
        reader = PdfReader(io.BytesIO(content))
        text_parts = []
        for page in reader.pages[:50]:  # Max 50 pages
            text = page.extract_text()
            if text:
                text_parts.append(text)
        return "\n".join(text_parts)
    except Exception as e:
        return f"Ошибка при чтении PDF: {e}"


def _parse_docx(content: bytes) -> str:
    """Extract text from Word document."""
    try:
        from docx import Document as DocxDocument
        doc = DocxDocument(io.BytesIO(content))
        paragraphs = [p.text for p in doc.paragraphs if p.text.strip()]
        return "\n".join(paragraphs)
    except Exception as e:
        return f"Ошибка при чтении DOCX: {e}"


def _parse_xlsx(content: bytes) -> str:
    """Extract data from Excel file."""
    try:
        from openpyxl import load_workbook
        wb = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
        text_parts = []
        for sheet_name in wb.sheetnames[:5]:  # Max 5 sheets
            sheet = wb[sheet_name]
            text_parts.append(f"--- Лист: {sheet_name} ---")
            rows_collected = 0
            for row in sheet.iter_rows(values_only=True):
                if rows_collected >= 200:  # Max 200 rows per sheet
                    text_parts.append("... [обрезано]")
                    break
                row_text = " | ".join(str(cell) if cell is not None else "" for cell in row)
                if row_text.strip():
                    text_parts.append(row_text)
                    rows_collected += 1
        wb.close()
        return "\n".join(text_parts)
    except Exception as e:
        return f"Ошибка при чтении Excel: {e}"


def _extract_file_content(filename: str, content: bytes) -> str:
    """Extract text from file based on extension."""
    extension = os.path.splitext(filename)[1].lower()
    
    if extension == ".pdf":
        text = _parse_pdf(content)
    elif extension == ".docx":
        text = _parse_docx(content)
    elif extension in (".xlsx", ".xls"):
        text = _parse_xlsx(content)
    else:
        # Try to decode as text
        try:
            text = content.decode("utf-8")
        except UnicodeDecodeError:
            try:
                text = content.decode("latin-1")
            except:
                text = f"[Бинарный файл, {len(content)} байт]"
    
    # Truncate if too long
    if len(text) > MAX_OFFICE_CONTENT_LENGTH:
        text = text[:MAX_OFFICE_CONTENT_LENGTH] + "\n... [обрезано]"
    
    return text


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


async def _resolve_workspace_id(
    db: AsyncSession, request: Request, workspace_id: str | None
) -> tuple[AuthCredentials, str]:
    auth_header = request.headers.get("Authorization") or ""
    if not auth_header.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized"
        )
    token = auth_header.removeprefix("Bearer ").strip()
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized"
        )
    user, payload = await _get_user_and_payload(db, token)
    token_workspace_id = payload.get("workspace_id")
    if token_workspace_id and workspace_id and token_workspace_id != workspace_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Workspace ID mismatch"
        )
    final_workspace_id = workspace_id or token_workspace_id
    if not final_workspace_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Workspace ID required"
        )
    # Verify membership
    if not user.is_super_admin:
        membership = await WorkspaceMember.fetch_member(db, user.id, final_workspace_id)
        if not membership:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Not a workspace member"
            )
    return user, final_workspace_id


def _build_verification_prompt(task_description: str, files_info: list[dict]) -> str:
    """Build prompt for AI verification of uploaded files."""
    files_section = ""
    for f in files_info:
        files_section += f"\n\n--- Файл: {f['filename']} ({f['size']} байт) ---\n"
        files_section += f["content"]
    
    return f"""Ты - AI верификатор задач. Проверь загруженные файлы на соответствие требованиям задачи.

ЗАДАЧА:
{task_description}

ЗАГРУЖЕННЫЕ ФАЙЛЫ:
{files_section}

ТВОЯ ЗАДАЧА:
1. Проанализируй содержимое файлов
2. Определи, соответствуют ли файлы требованиям задачи
3. Оцени уровень уверенности (0-100%)

КРИТЕРИИ УСПЕХА:
- Файлы должны содержать работу, связанную с описанием задачи
- Содержимое должно соответствовать типу требуемой работы
- Уровень уверенности >= 75% для успешной проверки

Ответь в формате JSON:
{{
    "passed": true/false,
    "confidence": число от 0 до 100,
    "feedback": "Подробное объяснение результата проверки"
}}
"""


async def _estimate_file_upload_task(
    db: AsyncSession,
    task: Task,
    files_info: list[dict],  # [{filename, size, content}]
    started_at: datetime,
    completed_at: datetime,
    workspace_id: str,
) -> tuple[float | None, str | None]:
    """
    Estimate time for file upload tasks based on file contents.
    
    Unlike commit-based estimation, this uses the actual uploaded files
    since the commit is made by the system, not the assignee.
    """
    # Calculate elapsed time
    elapsed_hours = (completed_at - started_at).total_seconds() / 3600
    
    # Build prompt with file contents
    files_summary = []
    for f in files_info:
        files_summary.append(f"- {f['filename']} ({f['size']} байт)")
        content_preview = f["content"][:500] if len(f["content"]) > 500 else f["content"]
        files_summary.append(f"  Содержимое: {content_preview}...")
    
    prompt = f"""Оцени время выполнения задачи на основе загруженных файлов.

ЗАДАЧА:
Название: {task.title}
Описание: {task.description or 'Нет описания'}

ПЕРИОД РАБОТЫ:
Начало: {started_at.isoformat()}
Завершение: {completed_at.isoformat()}
Прошло времени: {elapsed_hours:.1f} часов

ЗАГРУЖЕННЫЕ ФАЙЛЫ:
{chr(10).join(files_summary)}

ТВОЯ ЗАДАЧА:
Оцени, сколько реально часов потребовалось на создание этих файлов/документов.
Учитывай сложность содержимого и объём работы.

Ответь в формате JSON:
{{
    "hours": <число>,
    "reasoning": "Объяснение оценки"
}}
"""

    client = AIClient(db)
    payload = await client.chat_json_payload(
        action_key="file_upload_estimation",
        workspace_id=workspace_id,
        messages=[
            {"role": "system", "content": "Ты эксперт по оценке трудозатрат."},
            {"role": "user", "content": prompt},
        ],
        max_tokens=2000,
    )
    
    hours = payload.get("hours")
    reasoning = payload.get("reasoning")
    
    if hours is not None:
        task.estimated_hours = float(hours)
        task.ai_reasoning_summary = {
            **(task.ai_reasoning_summary or {}),
            "estimation": {
                "hours": hours,
                "reasoning": reasoning,
                "method": "file_upload",
            }
        }
        await db.commit()
        print(f"[FILE-UPLOAD] Task {task.id} estimated at {hours} hours via file content", flush=True)
    
    return hours, reasoning


async def _run_file_upload_verification(
    job_id: uuid.UUID,
    workspace_id: str,
    task_id: uuid.UUID,
    task_description: str,
    files_content: list[dict],  # [{filename, content_bytes, size}]
    user_id: uuid.UUID | None,
):
    """Background task for AI verification of uploaded files."""
    files_list = [f.get("filename") for f in files_content if f.get("filename")]
    prompt = None
    raw_response = None
    files_info: list[dict] = []
    async with SessionLocal() as db:
        try:
            job = await db.get(FileUploadJob, job_id)
            if not job:
                return

            job.status = "processing"
            job.updated_at = datetime.now(timezone.utc)
            await db.commit()

            print(f"[FILE-UPLOAD] Starting verification for job {job_id}", flush=True)

            # Extract content from all files
            files_info = []
            for f in files_content:
                content_text = _extract_file_content(f["filename"], f["content_bytes"])
                files_info.append({
                    "filename": f["filename"],
                    "size": f["size"],
                    "content": content_text,
                })

            # Build prompt and call AI
            prompt = _build_verification_prompt(task_description, files_info)
            
            system_prompt = (
                "You are a file verification AI. Analyze uploaded files against task requirements. "
                "Always respond with valid JSON containing: passed (boolean), confidence (0-100), feedback (string)."
            )
            
            client = AIClient(db)
            parsed_response, raw_response = await client.chat_json(
                action_key=ACTION_KEY,
                workspace_id=workspace_id,
                messages=[
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": prompt},
                ],
                max_tokens=20000,  # Increased 10x to handle large file content
            )
            
            # Parse AI response - already parsed by chat_json
            passed = parsed_response.get("passed", False)
            confidence = parsed_response.get("confidence", 0)
            feedback = parsed_response.get("feedback", "")

            now = datetime.now(timezone.utc)
            commit_sha = None
            repo_name = None
            final_passed = bool(passed and confidence >= 75)

            # If passed, upload files to repository
            if final_passed:
                try:
                    git_service = GitProviderService(db)
                    repo_info = await git_service.find_or_create_uploaded_files_repo(workspace_id)
                    repo_name = repo_info.get("full_name") or repo_info.get("path_with_namespace")
                    
                    # Get task info for commit message
                    task = await db.get(Task, task_id)
                    task_title = task.title if task else "Unknown Task"
                    
                    # Get user profile for commit message
                    username = "unknown"
                    if user_id:
                        profile_result = await db.execute(
                            select(Profile).where(Profile.user_id == user_id)
                        )
                        profile = profile_result.scalars().first()
                        if profile:
                            username = profile.gitlab_username or profile.username or "unknown"
                    
                    # Prepare files for commit
                    timestamp = now.strftime("%Y%m%d-%H%M%S")
                    commit_files = []
                    for f in files_content:
                        file_path = f"uploaded-files/task-{task_id}/{timestamp}/{f['filename']}"
                        content_b64 = base64.b64encode(f["content_bytes"]).decode("utf-8")
                        commit_files.append({
                            "path": file_path,
                            "content_b64": content_b64,
                            "encoding": "base64",
                        })
                    
                    commit_message = f"""Task submission: {task_title}

Task ID: {task_id}
Submitted by: {username}
Verification confidence: {confidence}%
Files: {', '.join(f['filename'] for f in files_content)}
"""
                    
                    commit_result = await git_service.commit_files_to_repo(
                        workspace_id=workspace_id,
                        repo=repo_name,
                        files=commit_files,
                        commit_message=commit_message,
                    )
                    commit_sha = commit_result.get("sha") or commit_result.get("id")
                    print(f"[FILE-UPLOAD] Files committed: {commit_sha}", flush=True)
                    
                except Exception as e:
                    print(f"[FILE-UPLOAD] Failed to commit files: {e}", flush=True)
                    # Don't fail the job, just note the error
                    feedback += f"\n\nПримечание: Не удалось загрузить файлы в репозиторий: {str(e)}"

            # Update job
            job.status = "completed"
            job.result = {
                "passed": final_passed,
                "confidence": confidence,
                "feedback": feedback,
                "commit_sha": commit_sha,
                "repo": repo_name,
            }
            job.completed_at = now
            job.updated_at = now
            await db.commit()

            # Update task
            task = await db.get(Task, task_id)
            if task:
                was_completed = task.status == "completed"
                verification_history = (
                    list(task.verification_history) if task.verification_history else []
                )
                attempt_result = {
                    "passed": final_passed,
                    "confidence": confidence,
                    "feedback": feedback,
                    "files": files_list,
                }
                if commit_sha:
                    attempt_result["commit_sha"] = commit_sha
                if repo_name:
                    attempt_result["repo"] = repo_name
                verification_history.append(
                    {
                        "timestamp": now.isoformat(),
                        "type": "file_upload",
                        "result": attempt_result,
                    }
                )
                task.verification_history = verification_history
                task.ai_verification_context = prompt or (
                    f"Проверка загруженных файлов для задачи:\n{task_description}\n"
                    f"Файлы: {', '.join(files_list) if files_list else 'не указаны'}"
                )
                task.ai_full_response = raw_response
                task.last_ai_verification_at = now
                if user_id:
                    task.last_ai_verification_by = user_id
                
                if final_passed:
                    task.code_review_passed = True
                    task.status = "completed"
                    task.completed_at = now
                    task.updated_at = now
                    task.github_repo = repo_name
                    task.commit_sha = commit_sha
                    task.ai_reasoning_summary = {
                        "type": "file_upload",
                        "feedback": feedback,
                        "confidence": confidence,
                        "files": [f["filename"] for f in files_content],
                    }
                    print(f"[FILE-UPLOAD] Task {task_id} marked as completed", flush=True)
                    
                    # Trigger time estimation for file upload tasks
                    if task.estimate_on_completion and task.started_at:
                        try:
                            estimated_hours, reasoning = await _estimate_file_upload_task(
                                db, task, files_info, task.started_at, now, workspace_id
                            )
                            if estimated_hours is not None:
                                task.estimated_hours = estimated_hours
                                print(f"[FILE-UPLOAD] Task {task_id} estimated at {estimated_hours} hours", flush=True)
                        except Exception as e:
                            import logging
                            logging.getLogger(__name__).warning(
                                f"Failed to estimate task hours for task {task_id}: {e}"
                            )
                
                await db.commit()

                if final_passed and not was_completed:
                    try:
                        from app.services.task_notifications import (
                            notify_admins_task_completed,
                        )
                        await notify_admins_task_completed(
                            db=db,
                            workspace_id=workspace_id,
                            task_id=str(task.id),
                            task_title=task.title,
                            task_description=task.description,
                            completed_by_user_id=user_id,
                        )
                    except Exception as e:
                        import logging
                        logging.getLogger(__name__).warning(
                            f"Failed to notify admins about completion for task {task_id}: {e}"
                        )

            print(f"[FILE-UPLOAD] Verification completed: passed={passed}, confidence={confidence}", flush=True)

        except Exception as exc:
            import traceback
            traceback.print_exc()
            now = datetime.now(timezone.utc)
            job = await db.get(FileUploadJob, job_id)
            if job:
                job.status = "failed"
                job.error_message = str(exc)
                job.completed_at = now
                job.updated_at = now
                await db.commit()
                task = await db.get(Task, task_id)
                if task:
                    verification_history = (
                        list(task.verification_history) if task.verification_history else []
                    )
                    attempt_result = {
                        "passed": False,
                        "confidence": 0,
                        "feedback": job.error_message,
                        "error": job.error_message,
                        "files": files_list,
                    }
                    verification_history.append(
                        {
                            "timestamp": now.isoformat(),
                            "type": "file_upload",
                            "result": attempt_result,
                        }
                    )
                    task.verification_history = verification_history
                    task.ai_verification_context = prompt or (
                        f"Проверка загруженных файлов для задачи:\n{task_description}\n"
                        f"Файлы: {', '.join(files_list) if files_list else 'не указаны'}"
                    )
                    task.ai_full_response = {
                        "type": "file_upload",
                        "error": job.error_message,
                    }
                    task.last_ai_verification_at = now
                    if user_id:
                        task.last_ai_verification_by = user_id
                    await db.commit()


@router.post(
    "/start-file-upload",
    response_model=EdgeStartFileUploadResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def start_file_upload(
    request: Request,
    background_tasks: BackgroundTasks,
    task_id: str = Form(...),
    task_description: str = Form(...),
    files: list[UploadFile] = File(...),
    db: AsyncSession = Depends(get_db),
) -> EdgeStartFileUploadResponse:
    """Start file upload verification job."""
    # Validate file count
    if len(files) > MAX_FILES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Maximum {MAX_FILES} files allowed"
        )
    
    if len(files) == 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one file is required"
        )

    # Authenticate and get workspace
    user, workspace_id = await _resolve_workspace_id(db, request, None)

    # Validate task_id
    try:
        task_uuid = uuid.UUID(task_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid task ID",
        ) from exc

    task = await db.get(Task, task_uuid)
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
    if task.workspace_id and str(task.workspace_id) != workspace_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Task does not belong to workspace",
        )

    # Check cooldown (30 minutes)
    if task.last_ai_verification_at:
        last_verification = task.last_ai_verification_at
        if last_verification.tzinfo is None:
            last_verification = last_verification.replace(tzinfo=timezone.utc)
        now = datetime.now(timezone.utc)
        diff_minutes = (now - last_verification).total_seconds() / 60
        if diff_minutes < COOLDOWN_MINUTES:
            remaining = int(COOLDOWN_MINUTES - diff_minutes)
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"Please wait {remaining} minutes before starting another verification"
            )

    # Read and validate files
    files_content = []
    files_metadata = []
    total_size = 0
    
    for file in files:
        # Read file content
        content = await file.read()
        file_size = len(content)
        total_size += file_size
        
        if file_size > MAX_FILE_SIZE:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"File {file.filename} exceeds {MAX_FILE_SIZE // (1024*1024)}MB limit"
            )
        
        files_content.append({
            "filename": file.filename or "unknown",
            "content_bytes": content,
            "size": file_size,
        })
        
        files_metadata.append({
            "filename": file.filename or "unknown",
            "size": file_size,
            "content_type": file.content_type or "application/octet-stream",
        })

    # Create job
    job = FileUploadJob(
        task_id=task_uuid,
        workspace_id=uuid.UUID(workspace_id),
        status="pending",
        files_metadata=files_metadata,
    )
    db.add(job)
    await db.commit()
    await db.refresh(job)

    # Start background task
    background_tasks.add_task(
        _run_file_upload_verification,
        job.id,
        workspace_id,
        task_uuid,
        task_description,
        files_content,
        user.id if user else None,
    )

    return EdgeStartFileUploadResponse(
        job_id=str(job.id),
        status="pending",
        message="File upload verification started",
    )


@router.post(
    "/check-file-upload",
    response_model=EdgeCheckFileUploadResponse,
)
async def check_file_upload(
    payload: EdgeCheckFileUploadRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeCheckFileUploadResponse:
    """Check file upload verification job status."""
    auth_header = request.headers.get("Authorization") or ""
    if not auth_header.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized"
        )
    token = auth_header.removeprefix("Bearer ").strip()
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized"
        )
    user, jwt_payload = await _get_user_and_payload(db, token)

    try:
        job_uuid = uuid.UUID(payload.job_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid job ID",
        ) from exc

    job = await db.get(FileUploadJob, job_uuid)
    if not job:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="File upload job not found"
        )

    # IDOR protection: verify workspace ownership
    token_workspace_id = jwt_payload.get("workspace_id")
    if not user.is_super_admin:
        if str(job.workspace_id) != token_workspace_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Access denied to this job"
            )

    result = None
    if job.result:
        result = FileUploadResult(
            passed=job.result.get("passed", False),
            confidence=job.result.get("confidence", 0),
            feedback=job.result.get("feedback", ""),
            commit_sha=job.result.get("commit_sha"),
            repo=job.result.get("repo"),
        )

    return EdgeCheckFileUploadResponse(
        status=job.status,
        result=result,
        error_message=job.error_message,
    )
