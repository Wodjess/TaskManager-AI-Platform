from __future__ import annotations

import uuid

from app.db.models.ai_model_setting import AIModelSetting

DEEPSEEK_DEFAULT_MODEL = "deepseek-reasoner"
DEEPSEEK_DEFAULT_PROVIDER = "deepseek"
DEEPSEEK_DEFAULT_ENDPOINT = "https://api.deepseek.com/chat/completions"

OPENAI_EMBEDDING_MODEL = "text-embedding-3-large"
OPENAI_PROVIDER = "openai"
OPENAI_EMBEDDINGS_ENDPOINT = "https://api.openai.com/v1/embeddings"

DEFAULT_ACTION_SETTINGS: list[dict[str, str]] = [
    {
        "action_key": "daily_summary",
        "action_name": "Суммаризация дня",
        "model_name": DEEPSEEK_DEFAULT_MODEL,
        "api_provider": DEEPSEEK_DEFAULT_PROVIDER,
        "api_endpoint": DEEPSEEK_DEFAULT_ENDPOINT,
    },
    {
        "action_key": "commits_chat",
        "action_name": "Чат о коммитах",
        "model_name": DEEPSEEK_DEFAULT_MODEL,
        "api_provider": DEEPSEEK_DEFAULT_PROVIDER,
        "api_endpoint": DEEPSEEK_DEFAULT_ENDPOINT,
    },
    {
        "action_key": "code_verification",
        "action_name": "Верификация кода задач",
        "model_name": DEEPSEEK_DEFAULT_MODEL,
        "api_provider": DEEPSEEK_DEFAULT_PROVIDER,
        "api_endpoint": DEEPSEEK_DEFAULT_ENDPOINT,
    },
    {
        "action_key": "continue_verification",
        "action_name": "Продолжение верификации кода",
        "model_name": DEEPSEEK_DEFAULT_MODEL,
        "api_provider": DEEPSEEK_DEFAULT_PROVIDER,
        "api_endpoint": DEEPSEEK_DEFAULT_ENDPOINT,
    },
    {
        "action_key": "task_completion_estimation",
        "action_name": "Оценка времени выполнения задачи",
        "model_name": DEEPSEEK_DEFAULT_MODEL,
        "api_provider": DEEPSEEK_DEFAULT_PROVIDER,
        "api_endpoint": DEEPSEEK_DEFAULT_ENDPOINT,
    },
    {
        "action_key": "task_hours_estimation",
        "action_name": "Оценка задач",
        "model_name": DEEPSEEK_DEFAULT_MODEL,
        "api_provider": DEEPSEEK_DEFAULT_PROVIDER,
        "api_endpoint": DEEPSEEK_DEFAULT_ENDPOINT,
    },
    {
        "action_key": "commit_hours_estimation",
        "action_name": "Оценка часов коммитов",
        "model_name": DEEPSEEK_DEFAULT_MODEL,
        "api_provider": DEEPSEEK_DEFAULT_PROVIDER,
        "api_endpoint": DEEPSEEK_DEFAULT_ENDPOINT,
    },
    {
        "action_key": "documentation_chat",
        "action_name": "Чат по документации",
        "model_name": DEEPSEEK_DEFAULT_MODEL,
        "api_provider": DEEPSEEK_DEFAULT_PROVIDER,
        "api_endpoint": DEEPSEEK_DEFAULT_ENDPOINT,
    },
    {
        "action_key": "documentation_query_expansion",
        "action_name": "Расширение запроса документации",
        "model_name": DEEPSEEK_DEFAULT_MODEL,
        "api_provider": DEEPSEEK_DEFAULT_PROVIDER,
        "api_endpoint": DEEPSEEK_DEFAULT_ENDPOINT,
    },
    {
        "action_key": "documentation_generation",
        "action_name": "Обновление документации",
        "model_name": DEEPSEEK_DEFAULT_MODEL,
        "api_provider": DEEPSEEK_DEFAULT_PROVIDER,
        "api_endpoint": DEEPSEEK_DEFAULT_ENDPOINT,
    },
    {
        "action_key": "documentation_embeddings",
        "action_name": "Индексация документации",
        "model_name": OPENAI_EMBEDDING_MODEL,
        "api_provider": OPENAI_PROVIDER,
        "api_endpoint": OPENAI_EMBEDDINGS_ENDPOINT,
    },
    {
        "action_key": "tasks_knowledge_chat",
        "action_name": "База знаний задач",
        "model_name": DEEPSEEK_DEFAULT_MODEL,
        "api_provider": DEEPSEEK_DEFAULT_PROVIDER,
        "api_endpoint": DEEPSEEK_DEFAULT_ENDPOINT,
    },
    {
        "action_key": "task_help_chat",
        "action_name": "Помощник по задаче",
        "model_name": DEEPSEEK_DEFAULT_MODEL,
        "api_provider": DEEPSEEK_DEFAULT_PROVIDER,
        "api_endpoint": DEEPSEEK_DEFAULT_ENDPOINT,
    },
    {
        "action_key": "creation_space",
        "action_name": "Creation Space",
        "model_name": DEEPSEEK_DEFAULT_MODEL,
        "api_provider": DEEPSEEK_DEFAULT_PROVIDER,
        "api_endpoint": DEEPSEEK_DEFAULT_ENDPOINT,
    },
    {
        "action_key": "problem_solver",
        "action_name": "Problem Solver",
        "model_name": DEEPSEEK_DEFAULT_MODEL,
        "api_provider": DEEPSEEK_DEFAULT_PROVIDER,
        "api_endpoint": DEEPSEEK_DEFAULT_ENDPOINT,
    },
    {
        "action_key": "file_finder",
        "action_name": "AI поиск и оценка",
        "model_name": DEEPSEEK_DEFAULT_MODEL,
        "api_provider": DEEPSEEK_DEFAULT_PROVIDER,
        "api_endpoint": DEEPSEEK_DEFAULT_ENDPOINT,
    },
    {
        "action_key": "file_upload_verification",
        "action_name": "Верификация загруженных файлов",
        "model_name": DEEPSEEK_DEFAULT_MODEL,
        "api_provider": DEEPSEEK_DEFAULT_PROVIDER,
        "api_endpoint": DEEPSEEK_DEFAULT_ENDPOINT,
    },
    {
        "action_key": "file_upload_estimation",
        "action_name": "Оценка времени загрузки файлов",
        "model_name": DEEPSEEK_DEFAULT_MODEL,
        "api_provider": DEEPSEEK_DEFAULT_PROVIDER,
        "api_endpoint": DEEPSEEK_DEFAULT_ENDPOINT,
    },
]


def get_default_action_settings(action_key: str) -> dict | None:
    for item in DEFAULT_ACTION_SETTINGS:
        if item["action_key"] == action_key:
            return dict(item)
    return None


def build_default_ai_model_settings(workspace_id: uuid.UUID) -> list[AIModelSetting]:
    return [
        AIModelSetting(
            workspace_id=workspace_id,
            action_key=item["action_key"],
            action_name=item["action_name"],
            model_name=item["model_name"],
            api_provider=item["api_provider"],
            api_endpoint=item["api_endpoint"],
        )
        for item in DEFAULT_ACTION_SETTINGS
    ]
