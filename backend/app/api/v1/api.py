from fastapi import APIRouter

from app.api.v1.routers import (
    ai_client,
    auth,
    edge_chat_about_commits,
    edge_documentation_chat,
    edge_auto_time_scheduler,
    edge_ai_writer_scheduler,
    edge_daily_summary_scheduler,
    edge_estimate_commit_hours,
    edge_estimate_task_hours,
    edge_change_user_password,
    edge_delete_user,
    edge_tasks_knowledge_chat,
    edge_verification,
    edge_update_documentation,
    edge_full_project_documentation,
    edge_increment_safety_scores,
    edge_index_documentation,
    edge_summarize_daily_work,
    edge_process_documentation_queue,
    edge_git,
    edge_verify_code_with_ai,
    git_providers,
    profiles,
    tasks,
    workspace_secrets,
    workspaces,
)

api_router = APIRouter()
api_router.include_router(auth.router)
api_router.include_router(workspaces.router)
api_router.include_router(profiles.router)
api_router.include_router(workspace_secrets.router)
api_router.include_router(ai_client.router)
api_router.include_router(edge_chat_about_commits.router)
api_router.include_router(edge_documentation_chat.router)
api_router.include_router(edge_auto_time_scheduler.router)
api_router.include_router(edge_ai_writer_scheduler.router)
api_router.include_router(edge_daily_summary_scheduler.router)
api_router.include_router(edge_estimate_commit_hours.router)
api_router.include_router(edge_estimate_task_hours.router)
api_router.include_router(edge_change_user_password.router)
api_router.include_router(edge_delete_user.router)
api_router.include_router(edge_tasks_knowledge_chat.router)
api_router.include_router(edge_verification.router)
api_router.include_router(edge_update_documentation.router)
api_router.include_router(edge_full_project_documentation.router)
api_router.include_router(edge_increment_safety_scores.router)
api_router.include_router(edge_index_documentation.router)
api_router.include_router(edge_summarize_daily_work.router)
api_router.include_router(edge_process_documentation_queue.router)
api_router.include_router(edge_git.router)
api_router.include_router(edge_verify_code_with_ai.router)
api_router.include_router(git_providers.router)
api_router.include_router(tasks.router)
