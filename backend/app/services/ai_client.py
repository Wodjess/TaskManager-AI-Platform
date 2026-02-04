from __future__ import annotations

import asyncio
import json
import os
import uuid
from datetime import datetime, timezone

import httpx
from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.ai_model_setting import AIModelSetting
from app.db.models.token_usage_log import TokenUsageLog
from app.db.models.workspace_secret import WorkspaceSecret

MODEL_ALIASES = {
    "deepseek v3.2 thinking": "deepseek-reasoner",
    "deepseek v3.2 non-thinking": "deepseek-chat",
    "deepseek v3.2 non thinking": "deepseek-chat",
    "claude sonnet 4.5": "claude-sonnet-4-5",
    "claude opus 4.5": "claude-opus-4-5",
}

ALLOWED_MODELS = {
    "claude-opus-4-5",
    "claude-sonnet-4-5",
    "deepseek-reasoner",
    "deepseek-chat",
    "gemini-3-flash-preview",
    "gemini-3-pro-preview",
    "gpt-5-mini",
    "gpt-5.1-codex-max",
}

REASONING_EFFORT_MODELS = {
    "gpt-5.1-codex-max",
}

# Models that require Responses API instead of Chat Completions
CODEX_MODELS = {
    "gpt-5.1-codex-max",
}

PROVIDER_SECRET_KEYS = {
    "openai": ["OPENAI_KEY"],
    "deepseek": ["DEEPSEEK_API_KEY", "DEEPSEEK_KEY"],
    "google": ["GOOGLE_API_KEY", "GEMINI_API_KEY"],
    "anthropic": ["ANTHROPIC_API_KEY"],
}

ANTHROPIC_API_ENDPOINT = "https://api.anthropic.com/v1/messages"
ANTHROPIC_VERSION = os.getenv("ANTHROPIC_VERSION", "2023-06-01")
ANTHROPIC_STRUCTURED_OUTPUTS_BETA = "structured-outputs-2025-11-13"

# JSON schemas for different action types (used with Anthropic structured outputs)
ACTION_JSON_SCHEMAS: dict[str, dict] = {
    "code_verification": {
        "type": "object",
        "properties": {
            "passed": {"type": "boolean"},
            "confidence": {"type": "number"},
            "feedback": {"type": "string"},
            "issues": {
                "type": "array",
                "items": {"type": "string"},
            },
        },
        "required": ["passed", "confidence", "feedback", "issues"],
        "additionalProperties": False,
    },
    "task_hours_estimation": {
        "type": "object",
        "properties": {
            "hours": {"type": "number"},
        },
        "required": ["hours"],
        "additionalProperties": False,
    },
    "commit_hours_estimation": {
        "type": "object",
        "properties": {
            "estimated_hours": {"type": "number"},
            "reasoning": {"type": "string"},
        },
        "required": ["estimated_hours", "reasoning"],
        "additionalProperties": False,
    },
    "task_completion_estimation": {
        "type": "object",
        "properties": {
            "relevant_commits": {
                "type": "array",
                "items": {"type": "string"},
            },
            "irrelevant_commits": {
                "type": "array",
                "items": {"type": "string"},
            },
            "break_periods": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "start": {"type": "string"},
                        "end": {"type": "string"},
                        "duration_hours": {"type": "number"},
                    },
                    "required": ["start", "end", "duration_hours"],
                    "additionalProperties": False,
                },
            },
            "estimated_hours": {"type": "number"},
            "reasoning": {"type": "string"},
        },
        "required": [
            "relevant_commits",
            "irrelevant_commits",
            "break_periods",
            "estimated_hours",
            "reasoning",
        ],
        "additionalProperties": False,
    },
}

# Default schema for unknown action types
DEFAULT_JSON_SCHEMA: dict = {
    "type": "object",
    "additionalProperties": False,
}


class AIClient:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def chat(
        self,
        action_key: str,
        workspace_id: uuid.UUID,
        messages: list[dict[str, str]],
        max_tokens: int,
    ) -> str:
        settings = await self._get_model_settings(action_key, workspace_id)
        model_name = self._normalize_model_name(settings.model_name)
        provider = self._normalize_provider(settings.api_provider)
        self._ensure_model_provider_compatible(model_name, provider)
        api_key = await self._get_api_key(workspace_id, provider)

        if model_name == "gpt-5.1-codex-max":
            headers = {
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            }
            endpoint = "https://api.openai.com/v1/responses"
            payload = {
                "model": model_name,
                "max_output_tokens": max_tokens,
                "reasoning": {"effort": "high"},
                "input": messages,
            }
            response_data = await self._post_chat(endpoint, headers, payload)
            answer = self._extract_response_answer(response_data)
            usage = response_data.get("usage", {})
            await self._log_usage_counts(
                action_key,
                model_name,
                int(usage.get("input_tokens") or 0),
                int(usage.get("output_tokens") or 0),
                int(usage.get("input_tokens") or 0)
                + int(usage.get("output_tokens") or 0),
                workspace_id,
            )
            return answer

        if provider == "google":
            endpoint = self._google_endpoint(settings.api_endpoint, model_name)
            payload = self._build_google_payload(messages, max_tokens)
            headers = {
                "x-goog-api-key": api_key,
                "Content-Type": "application/json",
            }
            response_data = await self._post_chat(endpoint, headers, payload)
            answer = self._extract_google_answer(response_data)
            await self._log_google_usage(action_key, model_name, response_data, workspace_id)
            return answer

        if provider == "anthropic":
            endpoint = settings.api_endpoint or ANTHROPIC_API_ENDPOINT
            payload = self._build_anthropic_payload(model_name, messages, max_tokens)
            headers = {
                "x-api-key": api_key,
                "anthropic-version": ANTHROPIC_VERSION,
                "Content-Type": "application/json",
            }
            response_data = await self._post_chat(endpoint, headers, payload)
            answer = self._extract_anthropic_answer(response_data)
            await self._log_anthropic_usage(action_key, model_name, response_data, workspace_id)
            return answer

        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
        max_token_field = self._openai_max_token_field(model_name)
        payload = {
            "model": model_name,
            "messages": messages,
            max_token_field: max_tokens,
        }
        if model_name in REASONING_EFFORT_MODELS:
            payload["reasoning"] = {"effort": "high"}

        response_data = await self._post_chat(settings.api_endpoint, headers, payload)
        answer = self._extract_answer(response_data)
        await self._log_usage(action_key, model_name, response_data, workspace_id)
        return answer

    async def embed_text(
        self,
        action_key: str,
        workspace_id: uuid.UUID,
        input_text: str,
        model: str = "text-embedding-3-large",
        dimensions: int = 1536,
    ) -> list[float]:
        api_key = await self._get_openai_key(workspace_id)
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
        payload = {
            "model": model,
            "input": input_text,
            "dimensions": dimensions,
        }
        response_data = await self._post_chat(
            "https://api.openai.com/v1/embeddings", headers, payload
        )
        data = response_data.get("data") or []
        if not data:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="LLM provider returned no embeddings",
            )
        embedding = data[0].get("embedding")
        if not embedding:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="LLM provider returned empty embedding",
            )
        usage = response_data.get("usage", {})
        prompt_tokens = int(usage.get("prompt_tokens") or 0)
        total_tokens = int(usage.get("total_tokens") or prompt_tokens)
        await self._log_usage_counts(
            action_key,
            model,
            prompt_tokens,
            0,
            total_tokens,
            workspace_id,
        )
        return embedding

    async def chat_json(
        self,
        action_key: str,
        workspace_id: uuid.UUID,
        messages: list[dict[str, str]],
        max_tokens: int,
    ) -> tuple[dict, dict]:
        settings = await self._get_model_settings(action_key, workspace_id)
        model_name = self._normalize_model_name(settings.model_name)
        provider = self._normalize_provider(settings.api_provider)
        self._ensure_model_provider_compatible(model_name, provider)
        api_key = await self._get_api_key(workspace_id, provider)

        if provider == "deepseek":
            headers = {
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            }
            endpoint = settings.api_endpoint or "https://api.deepseek.com/chat/completions"
            payload = {
                "model": model_name,
                "messages": messages,
                "max_tokens": max_tokens,
                "temperature": 0,
                "response_format": {"type": "json_object"},
            }
            response_data = await self._post_chat(endpoint, headers, payload)
            parsed = self._parse_chat_json(response_data)
            await self._log_usage(action_key, model_name, response_data, workspace_id)
            return parsed, response_data

        if model_name == "gpt-5.1-codex-max":
            headers = {
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            }
            endpoint = "https://api.openai.com/v1/responses"
            payload = {
                "model": model_name,
                "max_output_tokens": max_tokens,
                "reasoning": {"effort": "low"},
                "input": messages,
                "text": {"format": {"type": "json_object"}},
            }
            response_data = await self._post_chat(endpoint, headers, payload)
            parsed = self._parse_response_json(response_data)
            usage = response_data.get("usage", {})
            await self._log_usage_counts(
                action_key,
                model_name,
                int(usage.get("input_tokens") or 0),
                int(usage.get("output_tokens") or 0),
                int(usage.get("input_tokens") or 0) + int(usage.get("output_tokens") or 0),
                workspace_id,
            )
            return parsed, response_data

        if provider == "google":
            endpoint = self._google_endpoint(settings.api_endpoint, model_name)
            payload = self._build_google_payload(
                messages,
                max_tokens,
                response_mime_type="application/json",
            )
            headers = {
                "x-goog-api-key": api_key,
                "Content-Type": "application/json",
            }
            response_data = await self._post_chat(endpoint, headers, payload)
            content = self._extract_google_answer(response_data)
            parsed = self._parse_json_content(content)
            await self._log_google_usage(action_key, model_name, response_data, workspace_id)
            return parsed, response_data

        if provider == "anthropic":
            endpoint = settings.api_endpoint or ANTHROPIC_API_ENDPOINT
            payload = self._build_anthropic_payload(
                model_name,
                messages,
                max_tokens,
                json_mode=True,
                action_key=action_key,
            )
            headers = {
                "x-api-key": api_key,
                "anthropic-version": ANTHROPIC_VERSION,
                "anthropic-beta": ANTHROPIC_STRUCTURED_OUTPUTS_BETA,
                "Content-Type": "application/json",
            }
            response_data = await self._post_chat(endpoint, headers, payload)
            content = self._extract_anthropic_answer(response_data)
            parsed = self._parse_json_content(content)
            await self._log_anthropic_usage(action_key, model_name, response_data, workspace_id)
            return parsed, response_data

        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
        endpoint = settings.api_endpoint
        max_token_field = self._openai_max_token_field(model_name)
        payload = {
            "model": model_name,
            "messages": messages,
            max_token_field: max_tokens,
            "response_format": {"type": "json_object"},
        }
        response_data = await self._post_chat(endpoint, headers, payload)
        parsed = self._parse_chat_json(response_data)
        await self._log_usage(action_key, model_name, response_data, workspace_id)
        return parsed, response_data

    async def chat_json_payload(
        self,
        action_key: str,
        workspace_id: uuid.UUID,
        messages: list[dict[str, str]],
        max_tokens: int,
    ) -> dict:
        settings = await self._get_model_settings(action_key, workspace_id)
        model_name = self._normalize_model_name(settings.model_name)
        provider = self._normalize_provider(settings.api_provider)
        self._ensure_model_provider_compatible(model_name, provider)
        api_key = await self._get_api_key(workspace_id, provider)

        if provider == "deepseek":
            headers = {
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            }
            endpoint = settings.api_endpoint or "https://api.deepseek.com/chat/completions"
            payload = {
                "model": model_name,
                "messages": messages,
                "max_tokens": max_tokens,
                "temperature": 0,
                "response_format": {"type": "json_object"},
            }
            response_data = await self._post_chat(endpoint, headers, payload)
            parsed = self._parse_chat_json_payload(response_data)
            await self._log_usage(action_key, model_name, response_data, workspace_id)
            return parsed

        if model_name == "gpt-5.1-codex-max":
            headers = {
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            }
            endpoint = "https://api.openai.com/v1/responses"
            payload = {
                "model": model_name,
                "max_output_tokens": max_tokens,
                "reasoning": {"effort": "low"},
                "input": messages,
                "text": {"format": {"type": "json_object"}},
            }
            response_data = await self._post_chat(endpoint, headers, payload)
            parsed = self._parse_response_json_payload(response_data)
            usage = response_data.get("usage", {})
            await self._log_usage_counts(
                action_key,
                model_name,
                int(usage.get("input_tokens") or 0),
                int(usage.get("output_tokens") or 0),
                int(usage.get("input_tokens") or 0) + int(usage.get("output_tokens") or 0),
                workspace_id,
            )
            return parsed

        if provider == "google":
            endpoint = self._google_endpoint(settings.api_endpoint, model_name)
            payload = self._build_google_payload(
                messages,
                max_tokens,
                response_mime_type="application/json",
            )
            headers = {
                "x-goog-api-key": api_key,
                "Content-Type": "application/json",
            }
            response_data = await self._post_chat(endpoint, headers, payload)
            content = self._extract_google_answer(response_data)
            parsed = self._parse_json_any_content(content)
            await self._log_google_usage(action_key, model_name, response_data, workspace_id)
            return parsed

        if provider == "anthropic":
            endpoint = settings.api_endpoint or ANTHROPIC_API_ENDPOINT
            payload = self._build_anthropic_payload(
                model_name,
                messages,
                max_tokens,
                json_mode=True,
                action_key=action_key,
            )
            headers = {
                "x-api-key": api_key,
                "anthropic-version": ANTHROPIC_VERSION,
                "anthropic-beta": ANTHROPIC_STRUCTURED_OUTPUTS_BETA,
                "Content-Type": "application/json",
            }
            response_data = await self._post_chat(endpoint, headers, payload)
            content = self._extract_anthropic_answer(response_data)
            parsed = self._parse_json_any_content(content)
            await self._log_anthropic_usage(action_key, model_name, response_data, workspace_id)
            return parsed

        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
        endpoint = settings.api_endpoint
        max_token_field = self._openai_max_token_field(model_name)
        payload = {
            "model": model_name,
            "messages": messages,
            max_token_field: max_tokens,
            "response_format": {"type": "json_object"},
        }
        response_data = await self._post_chat(endpoint, headers, payload)
        parsed = self._parse_chat_json_payload(response_data)
        await self._log_usage(action_key, model_name, response_data, workspace_id)
        return parsed

    async def _get_model_settings(
        self, action_key: str, workspace_id: uuid.UUID
    ) -> AIModelSetting:
        result = await self.db.execute(
            select(AIModelSetting).where(
                AIModelSetting.action_key == action_key,
                AIModelSetting.workspace_id == workspace_id,
            )
        )
        settings = result.scalars().first()
        if not settings:
            result = await self.db.execute(
                select(AIModelSetting).where(
                    AIModelSetting.action_key == action_key,
                    AIModelSetting.workspace_id.is_(None),
                )
            )
            settings = result.scalars().first()
        if not settings:
            # Auto-create default settings for known action keys
            default_settings = self._get_default_action_settings(action_key)
            if default_settings:
                new_setting = AIModelSetting(
                    workspace_id=workspace_id,
                    action_key=action_key,
                    action_name=default_settings["action_name"],
                    model_name=default_settings["model_name"],
                    api_provider=default_settings["api_provider"],
                    api_endpoint=default_settings["api_endpoint"],
                )
                self.db.add(new_setting)
                await self.db.commit()
                await self.db.refresh(new_setting)
                return new_setting
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Model settings not found",
            )
        return settings

    def _get_default_action_settings(self, action_key: str) -> dict | None:
        """Return default settings for known action keys."""
        defaults = {
            "creation_space": {
                "action_name": "Creation Space",
                "model_name": "gpt-5.1-codex-max",
                "api_provider": "openai",
                "api_endpoint": "https://api.openai.com/v1/responses",
            },
            "daily_summary": {
                "action_name": "Суммаризация дня",
                "model_name": "gpt-5-mini",
                "api_provider": "openai",
                "api_endpoint": "https://api.openai.com/v1/chat/completions",
            },
            "commits_chat": {
                "action_name": "Чат о коммитах",
                "model_name": "gpt-5-mini",
                "api_provider": "openai",
                "api_endpoint": "https://api.openai.com/v1/chat/completions",
            },
            "code_verification": {
                "action_name": "Верификация кода задач",
                "model_name": "gpt-5.1-codex-max",
                "api_provider": "openai",
                "api_endpoint": "https://api.openai.com/v1/chat/completions",
            },
            "continue_verification": {
                "action_name": "Продолжение верификации кода",
                "model_name": "gpt-5.1-codex-max",
                "api_provider": "openai",
                "api_endpoint": "https://api.openai.com/v1/chat/completions",
            },
            "task_hours_estimation": {
                "action_name": "Оценка задач",
                "model_name": "gpt-5-mini",
                "api_provider": "openai",
                "api_endpoint": "https://api.openai.com/v1/chat/completions",
            },
            "commit_hours_estimation": {
                "action_name": "Оценка часов коммитов",
                "model_name": "gpt-5.1-codex-max",
                "api_provider": "openai",
                "api_endpoint": "https://api.openai.com/v1/chat/completions",
            },
            "documentation_chat": {
                "action_name": "Чат по документации",
                "model_name": "gpt-5.1-codex-max",
                "api_provider": "openai",
                "api_endpoint": "https://api.openai.com/v1/chat/completions",
            },
            "documentation_query_expansion": {
                "action_name": "Расширение запроса документации",
                "model_name": "gpt-5-mini",
                "api_provider": "openai",
                "api_endpoint": "https://api.openai.com/v1/chat/completions",
            },
            "documentation_generation": {
                "action_name": "Обновление документации",
                "model_name": "gpt-5.1-codex-max",
                "api_provider": "openai",
                "api_endpoint": "https://api.openai.com/v1/chat/completions",
            },
            "tasks_knowledge_chat": {
                "action_name": "База знаний задач",
                "model_name": "gpt-5.1-codex-max",
                "api_provider": "openai",
                "api_endpoint": "https://api.openai.com/v1/chat/completions",
            },
            "task_help_chat": {
                "action_name": "Помощник по задаче",
                "model_name": "gpt-5.1-codex-max",
                "api_provider": "openai",
                "api_endpoint": "https://api.openai.com/v1/chat/completions",
            },
        }
        return defaults.get(action_key)

    async def _get_api_key(self, workspace_id: uuid.UUID, provider: str) -> str:
        secret_keys = PROVIDER_SECRET_KEYS.get(provider)
        if not secret_keys:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Unsupported provider",
            )
        for secret_key in secret_keys:
            result = await self.db.execute(
                select(WorkspaceSecret).where(
                    WorkspaceSecret.workspace_id == workspace_id,
                    WorkspaceSecret.secret_key == secret_key,
                )
            )
            secret = result.scalars().first()
            if secret:
                return secret.secret_value
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Secret {', '.join(secret_keys)} not found",
        )

    async def _get_openai_key(self, workspace_id: uuid.UUID) -> str:
        try:
            return await self._get_api_key(workspace_id, "openai")
        except HTTPException as exc:
            if exc.status_code != status.HTTP_404_NOT_FOUND:
                raise
        env_key = os.getenv("OPENAI_KEY", "")
        if env_key:
            return env_key
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="OPENAI_KEY not found",
        )

    @staticmethod
    def _normalize_model_name(model_name: str) -> str:
        normalized = model_name.strip()
        alias_key = normalized.lower()
        normalized = MODEL_ALIASES.get(alias_key, normalized)
        if normalized not in ALLOWED_MODELS:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Unsupported model",
            )
        return normalized

    @staticmethod
    def _normalize_provider(provider: str) -> str:
        normalized = provider.strip().lower()
        if normalized not in PROVIDER_SECRET_KEYS:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Unsupported provider",
            )
        return normalized

    @staticmethod
    def _openai_max_token_field(model_name: str) -> str:
        if model_name.startswith("gpt-5"):
            return "max_completion_tokens"
        return "max_tokens"

    @staticmethod
    def _ensure_model_provider_compatible(model_name: str, provider: str) -> None:
        if model_name.startswith("deepseek") and provider != "deepseek":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="DeepSeek models require deepseek provider",
            )
        if model_name.startswith("gpt-") and provider != "openai":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="OpenAI models require openai provider",
            )
        if model_name.startswith("gemini-") and provider != "google":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Gemini models require google provider",
            )
        if model_name.startswith("claude-") and provider != "anthropic":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Claude models require anthropic provider",
            )

    @staticmethod
    async def _post_chat(
        endpoint: str,
        headers: dict[str, str],
        payload: dict[str, object],
    ) -> dict:
        timeout = httpx.Timeout(900.0)
        async with httpx.AsyncClient(timeout=timeout) as client:
            response: httpx.Response | None = None
            last_error: Exception | None = None
            for attempt in range(1, 4):
                try:
                    response = await client.post(endpoint, json=payload, headers=headers)
                except httpx.RequestError as exc:
                    last_error = exc
                    if attempt >= 3:
                        break
                    await asyncio.sleep(min(2 ** (attempt - 1), 8))
                    continue
                if response.status_code in (502, 503, 504) and attempt < 3:
                    await asyncio.sleep(min(2 ** (attempt - 1), 8))
                    continue
                break
            if response is None:
                error_text = str(last_error).strip() if last_error else ""
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail=(
                        f"LLM provider request failed: {type(last_error).__name__}: {error_text}"
                        if error_text
                        else f"LLM provider request failed: {type(last_error).__name__}"
                    ),
                )
        if response.status_code >= 400:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"LLM provider error: {response.text}",
            )
        return response.json()

    @staticmethod
    def _extract_answer(response_data: dict) -> str:
        choices = response_data.get("choices") or []
        if not choices:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="LLM provider returned no choices",
            )
        message = choices[0].get("message") or {}
        content = message.get("content")
        if not content:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="LLM provider returned empty response",
            )
        return content

    @staticmethod
    def _extract_response_answer(response_data: dict) -> str:
        output = response_data.get("output") or []
        message_output = None
        for item in output:
            if item.get("type") == "message":
                message_output = item
                break
        content_items = message_output.get("content") if message_output else None
        first_content = content_items[0] if isinstance(content_items, list) and content_items else None
        content = None
        if isinstance(first_content, dict):
            content = first_content.get("text") or first_content.get("output_text")
        if not content:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="LLM provider returned empty response",
            )
        return content

    @staticmethod
    def _parse_chat_json(response_data: dict) -> dict:
        choices = response_data.get("choices") or []
        if not choices:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="LLM provider returned no choices",
            )
        message = choices[0].get("message") or {}
        content = message.get("content")
        if not content:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="LLM provider returned empty response",
            )
        return AIClient._parse_json_content(content)

    @staticmethod
    def _parse_response_json(response_data: dict) -> dict:
        output = response_data.get("output") or []
        message_output = None
        for item in output:
            if item.get("type") == "message":
                message_output = item
                break
        content_items = message_output.get("content") if message_output else None
        first_content = content_items[0] if isinstance(content_items, list) and content_items else None
        content = None
        if isinstance(first_content, dict):
            content = first_content.get("text") or first_content.get("output_text")
        if content is None:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="LLM provider returned empty response",
            )
        return AIClient._parse_json_content(content)

    @staticmethod
    def _parse_chat_json_payload(response_data: dict) -> dict:
        choices = response_data.get("choices") or []
        if not choices:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="LLM provider returned no choices",
            )
        message = choices[0].get("message") or {}
        content = message.get("content")
        if not content:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="LLM provider returned empty response",
            )
        return AIClient._parse_json_any_content(content)

    @staticmethod
    def _parse_response_json_payload(response_data: dict) -> dict:
        output = response_data.get("output") or []
        message_output = None
        for item in output:
            if item.get("type") == "message":
                message_output = item
                break
        content_items = message_output.get("content") if message_output else None
        first_content = content_items[0] if isinstance(content_items, list) and content_items else None
        content = None
        if isinstance(first_content, dict):
            content = first_content.get("text") or first_content.get("output_text")
        if content is None:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="LLM provider returned empty response",
            )
        return AIClient._parse_json_any_content(content)

    @staticmethod
    def _clean_json_from_markdown(content: str) -> str:
        """Remove markdown code fences and extract JSON from response."""
        content = content.strip()

        # Remove ```json ... ``` wrapper
        if content.startswith("```json"):
            content = content[7:]
        elif content.startswith("```"):
            content = content[3:]

        if content.endswith("```"):
            content = content[:-3]

        content = content.strip()

        # Try to find JSON object boundaries if there's extra text
        if not content.startswith("{"):
            start = content.find("{")
            if start != -1:
                content = content[start:]

        if not content.endswith("}"):
            end = content.rfind("}")
            if end != -1:
                content = content[: end + 1]

        return content.strip()

    @staticmethod
    def _parse_json_content(content: str | dict) -> dict:
        if isinstance(content, dict):
            parsed = content
        else:
            cleaned = AIClient._clean_json_from_markdown(content)
            try:
                parsed = json.loads(cleaned)
            except json.JSONDecodeError as exc:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail="LLM provider returned invalid JSON",
                ) from exc

        if not isinstance(parsed, dict):
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="LLM provider returned invalid JSON",
            )

        if not isinstance(parsed.get("passed"), bool):
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail='Invalid "passed" field',
            )
        if not isinstance(parsed.get("confidence"), (int, float)):
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail='Invalid "confidence" field',
            )
        if not isinstance(parsed.get("feedback"), str):
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail='Invalid "feedback" field',
            )
        issues = parsed.get("issues")
        if not isinstance(issues, list):
            parsed["issues"] = []

        return parsed

    @staticmethod
    def _parse_json_any_content(content: str | dict) -> dict:
        if isinstance(content, dict):
            parsed = content
        else:
            cleaned = AIClient._clean_json_from_markdown(content)
            try:
                parsed = json.loads(cleaned)
            except json.JSONDecodeError as exc:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail="LLM provider returned invalid JSON",
                ) from exc

        if not isinstance(parsed, dict):
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="LLM provider returned invalid JSON",
            )

        return parsed

    @staticmethod
    def _google_endpoint(api_endpoint: str | None, model_name: str) -> str:
        if api_endpoint:
            if "{model}" in api_endpoint:
                return api_endpoint.replace("{model}", model_name)
            if "{model_name}" in api_endpoint:
                return api_endpoint.replace("{model_name}", model_name)
            return api_endpoint
        return f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent"

    @staticmethod
    def _build_google_payload(
        messages: list[dict[str, str]],
        max_tokens: int,
        response_mime_type: str | None = None,
    ) -> dict:
        system_texts: list[str] = []
        contents: list[dict[str, object]] = []
        for message in messages:
            role = message.get("role")
            content = message.get("content")
            if not content:
                continue
            if role == "system":
                system_texts.append(content)
                continue
            mapped_role = "model" if role == "assistant" else "user"
            contents.append({"role": mapped_role, "parts": [{"text": content}]})
        payload: dict[str, object] = {"contents": contents, "generationConfig": {}}
        generation_config = payload["generationConfig"]
        if isinstance(generation_config, dict):
            generation_config["maxOutputTokens"] = max_tokens
            if response_mime_type:
                generation_config["responseMimeType"] = response_mime_type
        if system_texts:
            payload["system_instruction"] = {"parts": [{"text": "\n\n".join(system_texts)}]}
        return payload

    @staticmethod
    def _build_anthropic_payload(
        model_name: str,
        messages: list[dict[str, str]],
        max_tokens: int,
        json_mode: bool = False,
        action_key: str | None = None,
    ) -> dict:
        system_texts: list[str] = []
        formatted_messages: list[dict[str, object]] = []
        for message in messages:
            role = message.get("role")
            content = message.get("content")
            if not content:
                continue
            if role == "system":
                system_texts.append(content)
                continue
            mapped_role = "assistant" if role == "assistant" else "user"
            formatted_messages.append(
                {"role": mapped_role, "content": [{"type": "text", "text": content}]}
            )
        payload: dict[str, object] = {
            "model": model_name,
            "max_tokens": max_tokens,
            "messages": formatted_messages,
        }
        if json_mode:
            # Use Anthropic structured outputs API for guaranteed JSON
            schema = ACTION_JSON_SCHEMAS.get(action_key, DEFAULT_JSON_SCHEMA) if action_key else DEFAULT_JSON_SCHEMA
            payload["output_format"] = {
                "type": "json_schema",
                "schema": schema,
            }
            system_texts.append(
                "Return a valid JSON object with the requested structure."
            )
        if system_texts:
            payload["system"] = "\n\n".join(system_texts)
        return payload

    @staticmethod
    def _extract_google_answer(response_data: dict) -> str:
        candidates = response_data.get("candidates") or []
        if not candidates:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="LLM provider returned no choices",
            )
        content = candidates[0].get("content") or {}
        parts = content.get("parts") or []
        if not parts:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="LLM provider returned empty response",
            )
        text_chunks = [
            part.get("text")
            for part in parts
            if isinstance(part, dict) and part.get("text")
        ]
        answer = "\n".join(text_chunks).strip()
        if not answer:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="LLM provider returned empty response",
            )
        return answer

    @staticmethod
    def _extract_anthropic_answer(response_data: dict) -> str:
        content_items = response_data.get("content") or []
        if not content_items:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="LLM provider returned empty response",
            )
        text_chunks = [
            item.get("text")
            for item in content_items
            if isinstance(item, dict) and item.get("type") == "text" and item.get("text")
        ]
        answer = "\n".join(text_chunks).strip()
        if not answer:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="LLM provider returned empty response",
            )
        return answer

    async def _log_google_usage(
        self,
        action_key: str,
        model_name: str,
        response_data: dict,
        workspace_id: uuid.UUID,
    ) -> None:
        usage = response_data.get("usageMetadata") or {}
        prompt_tokens = int(usage.get("promptTokenCount") or 0)
        completion_tokens = int(usage.get("candidatesTokenCount") or 0)
        total_tokens = int(usage.get("totalTokenCount") or 0)
        await self._log_usage_counts(
            action_key,
            model_name,
            prompt_tokens,
            completion_tokens,
            total_tokens,
            workspace_id,
        )

    async def _log_anthropic_usage(
        self,
        action_key: str,
        model_name: str,
        response_data: dict,
        workspace_id: uuid.UUID,
    ) -> None:
        usage = response_data.get("usage") or {}
        prompt_tokens = int(usage.get("input_tokens") or 0)
        completion_tokens = int(usage.get("output_tokens") or 0)
        total_tokens = prompt_tokens + completion_tokens
        await self._log_usage_counts(
            action_key,
            model_name,
            prompt_tokens,
            completion_tokens,
            total_tokens,
            workspace_id,
        )
    async def _log_usage(
        self,
        action_key: str,
        model_name: str,
        response_data: dict,
        workspace_id: uuid.UUID,
    ) -> None:
        usage = response_data.get("usage", {})
        await self._log_usage_counts(
            action_key,
            model_name,
            int(usage.get("prompt_tokens") or 0),
            int(usage.get("completion_tokens") or 0),
            int(usage.get("total_tokens") or 0),
            workspace_id,
        )

    async def _log_usage_counts(
        self,
        action_key: str,
        model_name: str,
        prompt_tokens: int,
        completion_tokens: int,
        total_tokens: int,
        workspace_id: uuid.UUID,
    ) -> None:
        log = TokenUsageLog(
            action_key=action_key,
            model_name=model_name,
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            total_tokens=total_tokens,
            workspace_id=workspace_id,
            created_at=datetime.now(timezone.utc),
        )
        self.db.add(log)
        await self.db.commit()

    async def get_provider_config(
        self, action_key: str, workspace_id: uuid.UUID
    ) -> tuple[str, str, str, dict[str, str]]:
        """
        Get provider configuration for streaming.
        Returns (model_name, provider, endpoint, headers).
        """
        settings = await self._get_model_settings(action_key, workspace_id)
        model_name = self._normalize_model_name(settings.model_name)
        provider = self._normalize_provider(settings.api_provider)
        self._ensure_model_provider_compatible(model_name, provider)
        api_key = await self._get_api_key(workspace_id, provider)

        if provider == "google":
            endpoint = self._google_endpoint(settings.api_endpoint, model_name)
            headers = {
                "x-goog-api-key": api_key,
                "Content-Type": "application/json",
            }
        elif provider == "anthropic":
            endpoint = settings.api_endpoint or ANTHROPIC_API_ENDPOINT
            headers = {
                "x-api-key": api_key,
                "anthropic-version": ANTHROPIC_VERSION,
                "Content-Type": "application/json",
            }
        else:
            # OpenAI / DeepSeek
            endpoint = settings.api_endpoint or "https://api.openai.com/v1/chat/completions"
            if provider == "deepseek":
                endpoint = settings.api_endpoint or "https://api.deepseek.com/chat/completions"
            # Codex models use Responses API
            if model_name in CODEX_MODELS:
                endpoint = "https://api.openai.com/v1/responses"
            headers = {
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            }

        return model_name, provider, endpoint, headers

    def is_responses_api_model(self, model_name: str) -> bool:
        """Check if model uses Responses API instead of Chat Completions."""
        return model_name in CODEX_MODELS

    def build_tools_payload(
        self,
        model_name: str,
        provider: str,
        messages: list[dict],
        tools: list[dict],
        max_tokens: int,
        stream: bool = True,
    ) -> dict:
        """Build request payload with tools for the given provider."""
        if provider == "google":
            payload = self._build_google_payload(messages, max_tokens)
            # Convert OpenAI-style tools to Google format
            function_declarations = []
            for tool in tools:
                func = tool.get("function", {})
                function_declarations.append({
                    "name": func.get("name"),
                    "description": func.get("description"),
                    "parameters": func.get("parameters"),
                })
            payload["tools"] = [{"functionDeclarations": function_declarations}]
            return payload

        if provider == "anthropic":
            payload = self._build_anthropic_payload(model_name, messages, max_tokens)
            # Convert OpenAI-style tools to Anthropic format
            anthropic_tools = []
            for tool in tools:
                func = tool.get("function", {})
                anthropic_tools.append({
                    "name": func.get("name"),
                    "description": func.get("description"),
                    "input_schema": func.get("parameters"),
                })
            payload["tools"] = anthropic_tools
            if stream:
                payload["stream"] = True
            return payload

        # Check if using Responses API (codex models)
        if self.is_responses_api_model(model_name):
            return self._build_responses_api_payload(model_name, messages, tools, max_tokens, stream)

        # OpenAI / DeepSeek Chat Completions format
        max_token_field = self._openai_max_token_field(model_name)
        payload = {
            "model": model_name,
            "messages": messages,
            max_token_field: max_tokens,
            "tools": tools,
            "tool_choice": "auto",
            "temperature": 0,
        }
        if stream:
            payload["stream"] = True
        return payload

    def _build_responses_api_payload(
        self,
        model_name: str,
        messages: list[dict],
        tools: list[dict],
        max_tokens: int,
        stream: bool = True,
    ) -> dict:
        """Build payload for OpenAI Responses API (used by codex models)."""
        # Extract system message as instructions
        instructions = None
        input_items = []
        
        print(f"[AI-CLIENT] Building Responses API payload, messages: {len(messages)}", flush=True)
        
        for msg in messages:
            role = msg.get("role", "")
            content = msg.get("content", "")
            msg_type = msg.get("type", "")  # Check type field for Responses API format
            
            # Handle Responses API format items (function_call, function_call_output)
            if msg_type == "function_call":
                input_items.append({
                    "type": "function_call",
                    "call_id": msg.get("call_id", ""),
                    "name": msg.get("name", ""),
                    "arguments": msg.get("arguments", "{}"),
                })
                print(f"[AI-CLIENT]   Added function_call: {msg.get('name', '')}", flush=True)
                continue
                
            if msg_type == "function_call_output":
                input_items.append({
                    "type": "function_call_output",
                    "call_id": msg.get("call_id", ""),
                    "output": msg.get("output", ""),
                })
                print(f"[AI-CLIENT]   Added function_call_output for call_id: {msg.get('call_id', '')}", flush=True)
                continue
            
            # Handle role-based messages (Chat Completions format)
            if role == "system":
                instructions = content
            elif role == "user":
                input_items.append({"role": "user", "content": content})
            elif role == "assistant":
                # Check if it's a function call response
                if msg.get("content") is None and msg.get("tool_calls"):
                    # This is handled differently - add function_call items
                    for tc in msg.get("tool_calls", []):
                        input_items.append({
                            "type": "function_call",
                            "call_id": tc.get("id", ""),
                            "name": tc.get("function", {}).get("name", ""),
                            "arguments": tc.get("function", {}).get("arguments", "{}"),
                        })
                else:
                    input_items.append({"role": "assistant", "content": content or ""})
            elif role == "tool":
                # Tool result in Chat Completions format -> function_call_output in Responses API
                input_items.append({
                    "type": "function_call_output",
                    "call_id": msg.get("tool_call_id", ""),
                    "output": msg.get("content", ""),
                })
        
        print(f"[AI-CLIENT] Built input with {len(input_items)} items", flush=True)
        for i, item in enumerate(input_items):
            item_type = item.get("type", item.get("role", "unknown"))
            print(f"[AI-CLIENT]   {i}: {item_type}", flush=True)
        
        # Convert OpenAI-style tools to Responses API format
        responses_tools = []
        for tool in tools:
            func = tool.get("function", {})
            responses_tools.append({
                "type": "function",
                "name": func.get("name"),
                "description": func.get("description"),
                "parameters": func.get("parameters"),
            })
        
        payload = {
            "model": model_name,
            "input": input_items,
            "tools": responses_tools,
            "tool_choice": "auto",
            "max_output_tokens": max_tokens,
        }
        
        # Don't include temperature for codex models - they don't support it
        if model_name not in CODEX_MODELS:
            payload["temperature"] = 0
        
        if instructions:
            payload["instructions"] = instructions
            
        if stream:
            payload["stream"] = True
            
        return payload

    @staticmethod
    def build_tool_result_messages(
        provider: str,
        tool_call_id: str,
        tool_name: str,
        tool_args: dict,
        result: str,
        reasoning_content: str | None = None,
        use_responses_api: bool = False,
    ) -> list[dict]:
        """Build messages to append after a tool call result.
        
        Args:
            provider: The AI provider (google, anthropic, openai, deepseek)
            tool_call_id: Unique ID for the tool call
            tool_name: Name of the tool that was called
            tool_args: Arguments passed to the tool
            result: Result from the tool execution
            reasoning_content: DeepSeek Thinking Mode reasoning content (required for deepseek-reasoner)
            use_responses_api: If True, use Responses API format for OpenAI
        """
        if provider == "google":
            return [
                {
                    "role": "model",
                    "parts": [{"functionCall": {"name": tool_name, "args": tool_args}}],
                },
                {
                    "role": "user",
                    "parts": [{"functionResponse": {"name": tool_name, "response": {"result": result}}}],
                },
            ]

        if provider == "anthropic":
            return [
                {
                    "role": "assistant",
                    "content": [{"type": "tool_use", "id": tool_call_id, "name": tool_name, "input": tool_args}],
                },
                {
                    "role": "user",
                    "content": [{"type": "tool_result", "tool_use_id": tool_call_id, "content": result}],
                },
            ]

        # OpenAI Responses API format
        if use_responses_api:
            return [
                {
                    "type": "function_call",
                    "call_id": tool_call_id,
                    "name": tool_name,
                    "arguments": json.dumps(tool_args) if isinstance(tool_args, dict) else tool_args,
                },
                {
                    "type": "function_call_output",
                    "call_id": tool_call_id,
                    "output": result,
                },
            ]

        # OpenAI / DeepSeek Chat Completions format
        assistant_message: dict = {
            "role": "assistant",
            "content": None,
            "tool_calls": [
                {
                    "id": tool_call_id,
                    "type": "function",
                    "function": {"name": tool_name, "arguments": json.dumps(tool_args)},
                }
            ],
        }
        
        # DeepSeek Thinking Mode requires reasoning_content in assistant message
        if provider == "deepseek" and reasoning_content is not None:
            assistant_message["reasoning_content"] = reasoning_content

        return [
            assistant_message,
            {
                "role": "tool",
                "tool_call_id": tool_call_id,
                "content": result,
            },
        ]

    @staticmethod
    def build_batch_tool_result_messages(
        provider: str,
        tool_calls: list[dict],
        reasoning_content: str | None = None,
        use_responses_api: bool = False,
    ) -> list[dict]:
        """Build messages for multiple tool calls from a single LLM response.
        
        For DeepSeek Reasoner, all tool_calls must be in ONE assistant message
        with the shared reasoning_content.
        
        Args:
            provider: The AI provider (google, anthropic, openai, deepseek)
            tool_calls: List of dicts with keys: id, name, args, result
            reasoning_content: DeepSeek Thinking Mode reasoning content
            use_responses_api: If True, use Responses API format for OpenAI
        """
        if not tool_calls:
            return []

        if provider == "google":
            # Google: model message + user message for each call
            result = []
            for tc in tool_calls:
                result.append({
                    "role": "model",
                    "parts": [{"functionCall": {"name": tc["name"], "args": tc["args"]}}],
                })
                result.append({
                    "role": "user",
                    "parts": [{"functionResponse": {"name": tc["name"], "response": {"result": tc["result"]}}}],
                })
            return result

        if provider == "anthropic":
            # Anthropic: one assistant with all tool_uses, one user with all tool_results
            assistant_content = [
                {"type": "tool_use", "id": tc["id"], "name": tc["name"], "input": tc["args"]}
                for tc in tool_calls
            ]
            user_content = [
                {"type": "tool_result", "tool_use_id": tc["id"], "content": tc["result"]}
                for tc in tool_calls
            ]
            return [
                {"role": "assistant", "content": assistant_content},
                {"role": "user", "content": user_content},
            ]

        # OpenAI Responses API format
        if use_responses_api:
            result = []
            for tc in tool_calls:
                result.append({
                    "type": "function_call",
                    "call_id": tc["id"],
                    "name": tc["name"],
                    "arguments": json.dumps(tc["args"]) if isinstance(tc["args"], dict) else tc["args"],
                })
                result.append({
                    "type": "function_call_output",
                    "call_id": tc["id"],
                    "output": tc["result"],
                })
            return result

        # OpenAI / DeepSeek: ONE assistant message with ALL tool_calls
        assistant_message: dict = {
            "role": "assistant",
            "content": None,
            "tool_calls": [
                {
                    "id": tc["id"],
                    "type": "function",
                    "function": {"name": tc["name"], "arguments": json.dumps(tc["args"])},
                }
                for tc in tool_calls
            ],
        }
        
        # DeepSeek Thinking Mode requires reasoning_content in assistant message
        if provider == "deepseek" and reasoning_content is not None:
            assistant_message["reasoning_content"] = reasoning_content
        
        # Add individual tool result messages
        tool_messages = [
            {"role": "tool", "tool_call_id": tc["id"], "content": tc["result"]}
            for tc in tool_calls
        ]
        
        return [assistant_message] + tool_messages
