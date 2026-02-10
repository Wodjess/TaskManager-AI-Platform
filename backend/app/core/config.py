from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv
from pydantic_settings import BaseSettings

# backend/app/core/config.py -> .../backend/app/core
# parents[0]=core, [1]=app, [2]=backend, [3]=repository root
PROJECT_ROOT = Path(__file__).resolve().parents[3]

DEFAULT_ALLOWED_ORIGINS = [
    "https://swifttask.ru",
    "https://www.swifttask.ru",
    "http://95.81.100.78:5173",
    "http://localhost:5173",
    "https://5d9ea5a0-60e2-48d6-9a0a-2bd6944b8b7b.lovableproject.com",
    "https://73fdc021-4330-491b-b00a-e66c8d9d3540-00-210mxthea9fam.worf.replit.dev",
]


def _parse_bool(value: str | None, default: bool = False) -> bool:
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "y", "on"}


def _parse_allowed_origins(value: str | None) -> list[str]:
    if not value:
        return DEFAULT_ALLOWED_ORIGINS.copy()
    items = [item.strip() for item in value.split(",")]
    cleaned = [item for item in items if item]
    return cleaned or DEFAULT_ALLOWED_ORIGINS.copy()


# Load .env so any direct os.getenv() usage elsewhere also works.
load_dotenv(PROJECT_ROOT / ".env", override=False)
load_dotenv(Path(".env"), override=False)


class Settings(BaseSettings):
    """Application settings.

    Primary configuration source is environment variables (and .env), but per-project
    secrets should live in public.workspace_secrets.
    """

    # Database
    database_url: str = ""

    # JWT
    jwt_secret_key: str = "change-me"
    jwt_algorithm: str = "HS256"
    access_token_exp_minutes: int = 240
    refresh_token_exp_days: int = 300

    # Fallbacks (DB secrets are preferred)
    gitlab_base_url: str = "https://gitlab.com"
    cron_secret: str | None = None
    # Optional: make CRON_SECRET deterministic by storing it in a specific workspace.
    # If set, CRON_SECRET will be loaded from workspace_secrets where workspace_id == this value.
    cron_secret_workspace_id: str | None = None

    # Debug
    sql_echo: bool = False

    # Telegram
    telegram_bot_token: str = ""

    # Twilio WhatsApp
    twilio_account_sid: str = "REDACTED_TWILIO_ACCOUNT_SID"
    twilio_auth_token: str = "REDACTED_TWILIO_AUTH_TOKEN"
    twilio_whatsapp_sender: str = "+19794935883"
    twilio_messaging_service_sid: str = ""
    twilio_verify_signature: bool = True
    twilio_webhook_base_url: str = "https://dev.swifttask.ru"
    twilio_reply_via_rest: bool = False
    twilio_template_new_task_sid: str = "HX996a6ff71170dc66ed43c21f78f8b7c6"
    twilio_template_task_status_sid: str = ""
    twilio_template_task_completed_sid: str = "HX90dd8235ac4a40b9db4e09ffffeed02c"
    twilio_template_problem_report_sid: str = "HX9b336e4d7adfc3bd1e533754cac341b9"

    # CORS
    allowed_origins: list[str] = DEFAULT_ALLOWED_ORIGINS.copy()
    app_base_url: str = ""

    # AI defaults
    documentation_chat_max_tokens: int = 40000
    documentation_query_expansion_max_tokens: int = 1000
    tasks_knowledge_chat_max_tokens: int = 10000
    chat_about_commits_max_tokens: int = 10000
    verification_start_max_tokens: int = 25000
    verification_continue_max_tokens: int = 25000
    estimate_task_hours_max_tokens: int = 8000
    estimate_commit_hours_max_tokens: int = 10500
    documentation_generation_max_tokens: int = 8000
    summarize_daily_work_max_tokens: int = 4550
    task_verification_max_tokens: int = 10100

    model_config = {
        "env_file": (str(PROJECT_ROOT / ".env"), ".env"),
        "case_sensitive": False,
        "extra": "ignore",
    }

    def model_post_init(self, __context) -> None:  # type: ignore[override]
        # Support legacy / alternative env var names.
        legacy_gitlab = os.getenv("GITLAB_URL") or os.getenv("GITLAB_BASE_URL")
        if legacy_gitlab:
            self.gitlab_base_url = legacy_gitlab.strip().strip('"').strip("'")

        # Parse ALLOWED_ORIGINS if present.
        env_allowed = os.getenv("ALLOWED_ORIGINS")
        if env_allowed is not None:
            self.allowed_origins = _parse_allowed_origins(env_allowed)

        # Default app base URL (used in emails).
        if not self.app_base_url:
            self.app_base_url = self.allowed_origins[0] if self.allowed_origins else ""

        # Parse SQL_ECHO if present.
        env_sql_echo = os.getenv("SQL_ECHO")
        if env_sql_echo is not None:
            self.sql_echo = _parse_bool(env_sql_echo, default=self.sql_echo)

        # Parse TWILIO_VERIFY_SIGNATURE if present.
        env_twilio_verify = os.getenv("TWILIO_VERIFY_SIGNATURE")
        if env_twilio_verify is not None:
            self.twilio_verify_signature = _parse_bool(
                env_twilio_verify, default=self.twilio_verify_signature
            )
        env_twilio_reply = os.getenv("TWILIO_REPLY_VIA_REST")
        if env_twilio_reply is not None:
            self.twilio_reply_via_rest = _parse_bool(
                env_twilio_reply, default=self.twilio_reply_via_rest
            )

        # Normalize DB URL: strip surrounding quotes (common in .env files).
        if self.database_url:
            self.database_url = self.database_url.strip().strip('"').strip("'")

        # Normalize Twilio values (strip surrounding quotes).
        if self.twilio_account_sid:
            self.twilio_account_sid = self.twilio_account_sid.strip().strip('"').strip("'")
        if self.twilio_auth_token:
            self.twilio_auth_token = self.twilio_auth_token.strip().strip('"').strip("'")
        if self.twilio_whatsapp_sender:
            self.twilio_whatsapp_sender = self.twilio_whatsapp_sender.strip().strip('"').strip("'")
        if self.twilio_messaging_service_sid:
            self.twilio_messaging_service_sid = (
                self.twilio_messaging_service_sid.strip().strip('"').strip("'")
            )
        if self.twilio_webhook_base_url:
            self.twilio_webhook_base_url = (
                self.twilio_webhook_base_url.strip().strip('"').strip("'")
            )
        if self.twilio_template_new_task_sid:
            self.twilio_template_new_task_sid = (
                self.twilio_template_new_task_sid.strip().strip('"').strip("'")
            )
        if self.twilio_template_task_status_sid:
            self.twilio_template_task_status_sid = (
                self.twilio_template_task_status_sid.strip().strip('"').strip("'")
            )
        if self.twilio_template_task_completed_sid:
            self.twilio_template_task_completed_sid = (
                self.twilio_template_task_completed_sid.strip().strip('"').strip("'")
            )
        if self.twilio_template_problem_report_sid:
            self.twilio_template_problem_report_sid = (
                self.twilio_template_problem_report_sid.strip().strip('"').strip("'")
            )


settings = Settings()
