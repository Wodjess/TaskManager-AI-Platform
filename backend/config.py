from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    database_url: str = "postgresql+asyncpg://postgres:postgres@localhost:5432/taskmanager"
    supabase_url: str = ""
    supabase_service_role_key: str = ""
    frontend_origin: str = "http://localhost:8080"
    auth_cookie_domain: str | None = None
    auth_cookie_secure: bool = False
    auth_cookie_samesite: str = "lax"
    auth_session_ttl_seconds: int = 60 * 60 * 24

    model_config = SettingsConfigDict(env_prefix="", env_file=".env", env_file_encoding="utf-8")


settings = Settings()
