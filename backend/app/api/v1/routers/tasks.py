import base64
import uuid as uuid_module
from datetime import datetime, timezone
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Request, UploadFile, status
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, get_current_user
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.file_upload_job import FileUploadJob
from app.db.models.task import Task
from app.db.models.app_role import AppRole
from app.db.models.workspace_member import WorkspaceMember
from app.db.session import SessionLocal
from app.schemas.task import (
    AttachmentUploadResult,
    CheckAttachmentUploadRequest,
    CheckAttachmentUploadResponse,
    StartAttachmentUploadResponse,
    TaskCreateRequest,
    TaskDeleteRequest,
    TaskDownloadAttachmentRequest,
    TaskGetRequest,
    TaskListRequest,
    TaskResponse,
    TaskToggleCheckboxRequest,
    TaskUpdateRequest,
    TaskVerifyResponse,
    TaskVerifyCodeRequest,
)
from app.services import tasks as tasks_service
from app.services.git_providers import GitProviderService
from app.services.tasks import TaskService
from app.services.task_notifications import notify_admins_task_completed_bg

router = APIRouter(prefix="/tasks", tags=["tasks"])

ADMIN_ROLES = {AppRole.ADMIN}


def _to_response(task: Task) -> TaskResponse:
    return TaskResponse(
        id=str(task.id),
        title=task.title,
        description=task.description,
        assigned_to=str(task.assigned_to) if task.assigned_to else None,
        assigned_by=str(task.assigned_by),
        status=task.status,
        priority=task.priority,
        deadline=task.deadline,
        created_at=task.created_at,
        updated_at=task.updated_at,
        completed_at=task.completed_at,
        workspace_id=str(task.workspace_id) if task.workspace_id else None,
        estimated_hours=task.estimated_hours,
        canvas_nodes=task.canvas_nodes,
        canvas_edges=task.canvas_edges,
        github_repo=task.github_repo,
        branch=task.branch,
        commit_sha=task.commit_sha,
        code_review_passed=task.code_review_passed,
        last_ai_verification_at=task.last_ai_verification_at,
        last_ai_verification_by=str(task.last_ai_verification_by)
        if task.last_ai_verification_by
        else None,
        ai_reasoning_summary=task.ai_reasoning_summary,
        ai_verification_context=task.ai_verification_context,
        ai_full_response=task.ai_full_response,
        verification_history=task.verification_history,
        file_finder_criteria=task.file_finder_criteria,
        started_at=task.started_at,
        estimate_on_completion=task.estimate_on_completion,
        attachments=task.attachments,
    )


import logging as _logging

_tasks_logger = _logging.getLogger(__name__)


async def _send_task_notifications(
    db_session,
    user_id,
    task_title: str,
    task_id: str,
    task_description: str,
):
    try:
        from app.services.push_notifications import send_new_task_notification
        await send_new_task_notification(
            db=db_session,
            user_id=user_id,
            task_title=task_title,
            task_id=task_id,
        )
    except Exception as e:
        _tasks_logger.warning(f"Failed to send push notification: {e}")
    
    try:
        from app.telegram.notifications import notify_user_new_task
        await notify_user_new_task(
            user_id=user_id,
            task_title=task_title,
            task_description=task_description,
        )
    except Exception as e:
        _tasks_logger.warning(f"Failed to send Telegram notification: {e}")

    try:
        from app.twilio.notifications import notify_user_new_task as notify_user_new_task_whatsapp
        await notify_user_new_task_whatsapp(
            user_id=user_id,
            task_title=task_title,
            task_description=task_description,
        )
    except Exception as e:
        _tasks_logger.warning(f"Failed to send WhatsApp notification: {e}")


async def _send_task_notifications_bg(
    user_id,
    task_title: str,
    task_id: str,
    task_description: str,
):
    try:
        async with SessionLocal() as db:
            await _send_task_notifications(
                db, user_id, task_title, task_id, task_description
            )
    except Exception as e:
        _tasks_logger.warning(f"Background notification error: {e}")


@router.post("/create", response_model=TaskResponse)
async def create_task(
    payload: TaskCreateRequest,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> TaskResponse:
    membership = await WorkspaceMember.fetch_member(
        db, current_user.id, payload.workspace_uuid
    )
    if not membership:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")
    if membership.role not in ADMIN_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only workspace administrators can create tasks",
        )

    task = await tasks_service.create_task(
        db,
        workspace_id=payload.workspace_uuid,
        assigned_by=current_user.id,
        payload=payload.model_dump(exclude={"workspace_uuid"}),
    )

    if task.assigned_to and task.assigned_to != current_user.id:
        background_tasks.add_task(
            _send_task_notifications_bg,
            task.assigned_to,
            task.title,
            str(task.id),
            task.description or "",
        )

    return _to_response(task)


@router.post("/list")
async def list_tasks(
    payload: TaskListRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> dict:
    membership = await WorkspaceMember.fetch_member(
        db, current_user.id, payload.workspace_uuid
    )
    if not membership:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")

    is_admin = membership.role in ADMIN_ROLES
    filters = payload.filters.model_dump(exclude_none=True) if payload.filters else {}
    pagination = (
        payload.pagination.model_dump(exclude_none=True)
        if payload.pagination
        else {"limit": 50, "offset": 0}
    )
    sort = (
        payload.sort.model_dump(exclude_none=True)
        if payload.sort
        else {"field": "created_at", "direction": "desc"}
    )

    tasks, total = await tasks_service.list_tasks(
        db,
        workspace_id=payload.workspace_uuid,
        user_id=current_user.id,
        is_admin=is_admin,
        filters=filters,
        pagination=pagination,
        sort=sort,
    )
    return {"total": total, "items": [_to_response(task) for task in tasks]}


@router.post("/get", response_model=TaskResponse)
async def get_task(
    payload: TaskGetRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> TaskResponse:
    membership = await WorkspaceMember.fetch_member(
        db, current_user.id, payload.workspace_uuid
    )
    if not membership:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")

    result = await db.execute(
        select(Task).where(
            Task.id == payload.task_id, Task.workspace_id == payload.workspace_uuid
        )
    )
    task = result.scalars().first()
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")

    if membership.role not in ADMIN_ROLES and task.assigned_to != current_user.id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")

    return _to_response(task)


@router.post("/update", response_model=TaskResponse)
async def update_task(
    payload: TaskUpdateRequest,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> TaskResponse:
    membership = await WorkspaceMember.fetch_member(
        db, current_user.id, payload.workspace_uuid
    )
    if not membership:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")

    patch = payload.patch.model_dump(exclude_unset=True)
    task = await tasks_service.update_task(
        db,
        workspace_id=payload.workspace_uuid,
        task_id=payload.task_id,
        user_id=current_user.id,
        is_admin=membership.role in ADMIN_ROLES,
        patch=patch,
    )

    if patch.get("status") == "completed" and task.status == "completed":
        background_tasks.add_task(
            notify_admins_task_completed_bg,
            workspace_id=payload.workspace_uuid,
            task_id=str(task.id),
            task_title=task.title,
            task_description=task.description,
            completed_by_user_id=current_user.id,
        )
    return _to_response(task)


@router.post("/delete")
async def delete_task(
    payload: TaskDeleteRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> dict:
    membership = await WorkspaceMember.fetch_member(
        db, current_user.id, payload.workspace_uuid
    )
    if not membership:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")
    if membership.role not in ADMIN_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only workspace administrators can delete tasks",
        )

    await tasks_service.delete_task(
        db, workspace_id=payload.workspace_uuid, task_id=payload.task_id
    )
    return {"status": "deleted"}


@router.post("/toggle-checkbox", response_model=TaskResponse)
async def toggle_checkbox(
    payload: TaskToggleCheckboxRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> TaskResponse:
    """Toggle a checkbox in task description.
    
    Allowed for assigned user or workspace admin.
    """
    task = await tasks_service.toggle_checkbox(
        db,
        workspace_id=payload.workspace_uuid,
        task_id=payload.task_id,
        user_id=current_user.id,
        checkbox_index=payload.checkbox_index,
        checked=payload.checked,
    )
    return _to_response(task)


@router.post("/verify-code-with-ai", response_model=TaskVerifyResponse)
async def verify_code_with_ai(
    payload: TaskVerifyCodeRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> TaskVerifyResponse:
    return await TaskService.verify_code_with_ai(
        db,
        user=current_user,
        task_id=payload.task_id,
        workspace_id=payload.workspace_uuid,
        commit_sha=payload.commit_sha,
        repo=payload.repo,
        task_description=payload.task_description,
    )


MAX_FILES = 10
MAX_FILE_SIZE = 50 * 1024 * 1024  # 50MB


@router.post("/create-with-attachments", response_model=TaskResponse)
async def create_task_with_attachments(
    workspace_uuid: Annotated[str, Form()],
    title: Annotated[str, Form()],
    description: Annotated[str | None, Form()] = None,
    priority: Annotated[int, Form()] = 5,
    deadline: Annotated[str | None, Form()] = None,
    assigned_to: Annotated[str | None, Form()] = None,
    estimate_on_completion: Annotated[bool, Form()] = False,
    files: list[UploadFile] = File(default=[]),
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> TaskResponse:
    """Create a task with file attachments.
    
    Files are uploaded to the 'Uploaded Files' Git repository.
    """
    import logging
    logger = logging.getLogger(__name__)
    from app.services.push_notifications import send_new_task_notification

    # Log incoming request for debugging
    file_names = [f.filename for f in files if f.filename]
    logger.info(
        f"create-with-attachments: workspace={workspace_uuid}, title={title}, "
        f"files_count={len(file_names)}, files={file_names}"
    )

    # Check workspace membership and admin role
    membership = await WorkspaceMember.fetch_member(
        db, current_user.id, workspace_uuid
    )
    if not membership:
        logger.warning(f"create-with-attachments: user {current_user.id} not in workspace {workspace_uuid}")
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")
    if membership.role not in ADMIN_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only workspace administrators can create tasks",
        )

    # Validate files
    if len(files) > MAX_FILES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Maximum {MAX_FILES} files allowed",
        )

    # Validate Git provider BEFORE creating task (if files are attached)
    has_files = files and len(files) > 0 and files[0].filename
    if has_files:
        git_service = GitProviderService(db)
        try:
            provider_config = await git_service.get_provider_config(workspace_uuid)
            logger.info(f"create-with-attachments: using Git provider '{provider_config.provider}'")
        except HTTPException as e:
            logger.error(f"create-with-attachments: Git provider not configured - {e.detail}")
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Для загрузки файлов необходимо настроить Git провайдер (GitLab или GitHub) в настройках workspace",
            )
        except Exception as e:
            logger.error(f"create-with-attachments: Git provider error - {e}")
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Ошибка Git провайдера: {str(e)}",
            )

    # Create task
    deadline_dt = None
    if deadline:
        try:
            deadline_dt = datetime.fromisoformat(deadline.replace("Z", "+00:00"))
        except ValueError:
            pass

    logger.info(f"create-with-attachments: creating task in DB")
    task = await tasks_service.create_task(
        db,
        workspace_id=workspace_uuid,
        assigned_by=current_user.id,
        payload={
            "title": title,
            "description": description,
            "priority": priority,
            "deadline": deadline_dt,
            "assigned_to": assigned_to,
            "estimate_on_completion": estimate_on_completion,
        },
    )
    logger.info(f"create-with-attachments: task created with id={task.id}")

    # Process attachments if any
    attachments = []
    if has_files:
        # git_service was already created during validation
        git_service = GitProviderService(db)
        
        try:
            logger.info(f"create-with-attachments: finding/creating uploads repository")
            # Find or create the uploads repository
            repo_info = await git_service.find_or_create_uploaded_files_repo(workspace_uuid)
            repo_name = repo_info.get("full_name") or repo_info.get("path_with_namespace")
            default_branch = repo_info.get("default_branch", "main")
            logger.info(f"create-with-attachments: using repo={repo_name}, branch={default_branch}")

            # Read and encode files
            files_to_commit = []
            for file in files:
                if not file.filename:
                    continue
                
                content = await file.read()
                if len(content) > MAX_FILE_SIZE:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail=f"File '{file.filename}' exceeds {MAX_FILE_SIZE // (1024*1024)}MB limit",
                    )
                
                file_path = f"task-attachments/{task.id}/{file.filename}"
                content_b64 = base64.b64encode(content).decode("utf-8")
                
                files_to_commit.append({
                    "path": file_path,
                    "content_b64": content_b64,
                    "encoding": "base64",
                })
                
                attachments.append({
                    "filename": file.filename,
                    "path": file_path,
                    "size": len(content),
                    "uploaded_at": datetime.now(timezone.utc).isoformat(),
                    "repo": repo_name,
                })
                logger.info(f"create-with-attachments: prepared file {file.filename} ({len(content)} bytes)")

            # Commit files to repository
            if files_to_commit:
                logger.info(f"create-with-attachments: committing {len(files_to_commit)} files to Git")
                commit_result = await git_service.commit_files_to_repo(
                    workspace_id=workspace_uuid,
                    repo=repo_name,
                    files=files_to_commit,
                    commit_message=f"Add attachments for task: {title}",
                    branch=default_branch,
                )
                
                # Add commit SHA to all attachments
                commit_sha = commit_result.get("sha", "")
                for att in attachments:
                    att["commit_sha"] = commit_sha
                logger.info(f"create-with-attachments: files committed, sha={commit_sha}")

        except HTTPException:
            raise
        except Exception as e:
            logger.error(f"create-with-attachments: failed to upload attachments - {e}", exc_info=True)
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"Не удалось загрузить файлы: {str(e)}",
            )

    # Update task with attachments if any
    if attachments:
        task = await tasks_service.update_task(
            db,
            workspace_id=workspace_uuid,
            task_id=str(task.id),
            user_id=current_user.id,
            is_admin=True,
            patch={"attachments": attachments},
        )

    # Send push notification to assigned user
    if task.assigned_to and task.assigned_to != current_user.id:
        try:
            await send_new_task_notification(
                db=db,
                user_id=task.assigned_to,
                task_title=task.title,
                task_id=str(task.id),
            )
        except Exception as e:
            import logging
            logging.getLogger(__name__).warning(f"Failed to send push notification: {e}")

    return _to_response(task)


@router.post("/download-attachment")
async def download_attachment(
    payload: TaskDownloadAttachmentRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> StreamingResponse:
    """Download an attachment from a task."""
    # Check workspace membership
    membership = await WorkspaceMember.fetch_member(
        db, current_user.id, payload.workspace_uuid
    )
    if not membership:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")

    # Get task
    result = await db.execute(
        select(Task).where(
            Task.id == payload.task_id, Task.workspace_id == payload.workspace_uuid
        )
    )
    task = result.scalars().first()
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")

    # Check access (admin or assigned user)
    if membership.role not in ADMIN_ROLES and task.assigned_to != current_user.id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")

    # Find attachment in task.attachments
    attachments = task.attachments or []
    attachment = None
    for att in attachments:
        if att.get("filename") == payload.filename:
            attachment = att
            break
    
    if not attachment:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Attachment '{payload.filename}' not found",
        )

    # Get file from Git repository
    git_service = GitProviderService(db)
    
    try:
        provider_config = await git_service.get_provider_config(payload.workspace_uuid)
        repo_info = await git_service.find_or_create_uploaded_files_repo(payload.workspace_uuid)
        default_branch = repo_info.get("default_branch", "main")
        
        content = await git_service.get_file_content_raw(
            workspace_id=payload.workspace_uuid,
            repo=attachment["repo"],
            file_path=attachment["path"],
            branch=default_branch,
        )
        
        if content is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="File not found in repository",
            )
        
        # Determine content type based on file extension
        import mimetypes
        content_type, _ = mimetypes.guess_type(payload.filename)
        if not content_type:
            content_type = "application/octet-stream"
        
        def iter_content():
            yield content
        
        return StreamingResponse(
            iter_content(),
            media_type=content_type,
            headers={
                "Content-Disposition": f'attachment; filename="{payload.filename}"',
                "Content-Length": str(len(content)),
            },
        )
        
    except HTTPException:
        raise
    except Exception as e:
        import logging
        logging.getLogger(__name__).error(f"Failed to download attachment: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to download attachment",
        )


# ==================== Async Attachment Upload ====================

async def _run_attachment_upload(
    job_id: uuid_module.UUID,
    workspace_id: str,
    task_id: uuid_module.UUID,
    task_title: str,
    files_content: list[dict],  # [{filename, content_bytes, size}]
):
    """Background task for uploading attachments to Git repository."""
    async with SessionLocal() as db:
        try:
            job = await db.get(FileUploadJob, job_id)
            if not job:
                return

            job.status = "processing"
            job.updated_at = datetime.now(timezone.utc)
            await db.commit()

            print(f"[ATTACHMENT-UPLOAD] Starting upload for job {job_id}", flush=True)

            now = datetime.now(timezone.utc)
            commit_sha = None
            repo_name = None
            attachments = []

            try:
                git_service = GitProviderService(db)
                repo_info = await git_service.find_or_create_uploaded_files_repo(workspace_id)
                repo_name = repo_info.get("full_name") or repo_info.get("path_with_namespace")
                default_branch = repo_info.get("default_branch", "main")
                
                # Prepare files for commit
                commit_files = []
                for f in files_content:
                    file_path = f"task-attachments/{task_id}/{f['filename']}"
                    content_b64 = base64.b64encode(f["content_bytes"]).decode("utf-8")
                    commit_files.append({
                        "path": file_path,
                        "content_b64": content_b64,
                        "encoding": "base64",
                    })
                    
                    attachments.append({
                        "filename": f["filename"],
                        "path": file_path,
                        "size": f["size"],
                        "uploaded_at": now.isoformat(),
                        "repo": repo_name,
                    })
                
                commit_message = f"Add attachments for task: {task_title}"
                
                commit_result = await git_service.commit_files_to_repo(
                    workspace_id=workspace_id,
                    repo=repo_name,
                    files=commit_files,
                    commit_message=commit_message,
                    branch=default_branch,
                )
                commit_sha = commit_result.get("sha") or commit_result.get("id")
                
                # Add commit_sha to all attachments
                for att in attachments:
                    att["commit_sha"] = commit_sha
                
                print(f"[ATTACHMENT-UPLOAD] Files committed: {commit_sha}", flush=True)
                    
            except Exception as e:
                print(f"[ATTACHMENT-UPLOAD] Failed to commit files: {e}", flush=True)
                raise

            # Update task with attachments
            task = await db.get(Task, task_id)
            if task:
                existing_attachments = task.attachments or []
                task.attachments = existing_attachments + attachments
                task.updated_at = now
                await db.commit()
                print(f"[ATTACHMENT-UPLOAD] Task {task_id} updated with {len(attachments)} attachments", flush=True)

            # Update job
            job.status = "completed"
            job.result = {
                "success": True,
                "commit_sha": commit_sha,
                "repo": repo_name,
                "files_uploaded": len(files_content),
            }
            job.completed_at = now
            job.updated_at = now
            await db.commit()

            print(f"[ATTACHMENT-UPLOAD] Upload completed successfully", flush=True)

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


@router.post(
    "/upload-attachments",
    response_model=StartAttachmentUploadResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def start_attachment_upload(
    request: Request,
    background_tasks: BackgroundTasks,
    task_id: Annotated[str, Form()],
    workspace_uuid: Annotated[str, Form()],
    task_title: Annotated[str, Form()],
    files: list[UploadFile] = File(...),
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> StartAttachmentUploadResponse:
    """Start async attachment upload job for a task."""
    import logging
    logger = logging.getLogger(__name__)
    
    # Validate file count
    if len(files) > MAX_FILES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Maximum {MAX_FILES} files allowed"
        )
    
    if len(files) == 0 or not files[0].filename:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one file is required"
        )

    # Check workspace membership
    membership = await WorkspaceMember.fetch_member(
        db, current_user.id, workspace_uuid
    )
    if not membership:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")
    if membership.role not in ADMIN_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only workspace administrators can upload attachments",
        )

    # Validate task exists and belongs to workspace
    try:
        task_uuid = uuid_module.UUID(task_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid task ID",
        ) from exc

    task = await db.get(Task, task_uuid)
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
    if task.workspace_id and str(task.workspace_id) != workspace_uuid:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Task does not belong to workspace",
        )

    # Read and validate files
    files_content = []
    files_metadata = []
    
    for file in files:
        if not file.filename:
            continue
        content = await file.read()
        file_size = len(content)
        
        if file_size > MAX_FILE_SIZE:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"File {file.filename} exceeds {MAX_FILE_SIZE // (1024*1024)}MB limit"
            )
        
        files_content.append({
            "filename": file.filename,
            "content_bytes": content,
            "size": file_size,
        })
        
        files_metadata.append({
            "filename": file.filename,
            "size": file_size,
            "content_type": file.content_type or "application/octet-stream",
        })

    logger.info(
        f"upload-attachments: task={task_id}, files_count={len(files_content)}, "
        f"files={[f['filename'] for f in files_content]}"
    )

    # Create job
    job = FileUploadJob(
        task_id=task_uuid,
        workspace_id=uuid_module.UUID(workspace_uuid),
        status="pending",
        files_metadata=files_metadata,
    )
    db.add(job)
    await db.commit()
    await db.refresh(job)

    # Start background task
    background_tasks.add_task(
        _run_attachment_upload,
        job.id,
        workspace_uuid,
        task_uuid,
        task_title,
        files_content,
    )

    return StartAttachmentUploadResponse(
        job_id=str(job.id),
        task_id=task_id,
        status="pending",
        message="Attachment upload started",
    )


@router.post(
    "/check-attachment-upload",
    response_model=CheckAttachmentUploadResponse,
)
async def check_attachment_upload(
    payload: CheckAttachmentUploadRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> CheckAttachmentUploadResponse:
    """Check attachment upload job status."""
    try:
        job_uuid = uuid_module.UUID(payload.job_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid job ID",
        ) from exc

    job = await db.get(FileUploadJob, job_uuid)
    if not job:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Upload job not found"
        )

    # IDOR protection: verify workspace ownership
    if not current_user.is_super_admin:
        membership = await WorkspaceMember.fetch_member(
            db, current_user.id, str(job.workspace_id)
        )
        if not membership:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Access denied to this job"
            )

    result = None
    if job.result:
        result = AttachmentUploadResult(
            success=job.result.get("success", False),
            commit_sha=job.result.get("commit_sha"),
            repo=job.result.get("repo"),
            files_uploaded=job.result.get("files_uploaded", 0),
        )

    return CheckAttachmentUploadResponse(
        status=job.status,
        result=result,
        error_message=job.error_message,
    )
