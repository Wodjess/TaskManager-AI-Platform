import base64
from datetime import datetime, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, get_current_user
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.task import Task
from app.db.models.app_role import AppRole
from app.db.models.workspace_member import WorkspaceMember
from app.schemas.task import (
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
        started_at=task.started_at,
        estimate_on_completion=task.estimate_on_completion,
        attachments=task.attachments,
    )


@router.post("/create", response_model=TaskResponse)
async def create_task(
    payload: TaskCreateRequest,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> TaskResponse:
    from app.services.push_notifications import send_new_task_notification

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

    # Send push notification to assigned user if task is assigned
    if task.assigned_to and task.assigned_to != current_user.id:
        try:
            await send_new_task_notification(
                db=db,
                user_id=task.assigned_to,
                task_title=task.title,
                task_id=str(task.id),
            )
        except Exception as e:
            # Don't fail task creation if notification fails
            import logging
            logging.getLogger(__name__).warning(f"Failed to send push notification: {e}")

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
