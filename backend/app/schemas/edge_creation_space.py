from __future__ import annotations

from pydantic import BaseModel, Field


class ChatHistoryItem(BaseModel):
    role: str
    content: str


class MemoryItem(BaseModel):
    category: str  # architecture, employee_expertise, file_structure, code_pattern, dependency
    key: str
    summary: str
    related_files: list[str] | None = None
    related_employees: list[str] | None = None


class CreationSpaceChatRequest(BaseModel):
    question: str
    chat_history: list[ChatHistoryItem] | None = None
    workspace_id: str | None = None
    memory: list[MemoryItem] | None = None
    session_id: str | None = None  # For linking to uploaded files


class TaskPreview(BaseModel):
    title: str
    description: str
    assigned_to: str
    assigned_to_name: str
    assigned_to_job_title: str | None = None
    priority: int = 5
    deadline: str | None = None


class TaskConfirmationEvent(BaseModel):
    type: str = "task_confirmation"
    confirmation_id: str
    task_preview: TaskPreview


class ConfirmTaskRequest(BaseModel):
    confirmation_id: str
    workspace_id: str | None = None
    priority: int | None = None
    deadline: str | None = None


class EmployeeInfo(BaseModel):
    user_id: str
    username: str
    full_name: str
    job_title: str | None
    open_tasks_count: int
    recent_tasks: list[str]


# === File Upload Schemas ===

class UploadedFileInfo(BaseModel):
    file_id: str
    filename: str
    size: int
    content_preview: str  # First 500 characters


class UploadFilesResponse(BaseModel):
    files: list[UploadedFileInfo]
    session_id: str
