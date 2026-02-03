from __future__ import annotations

import logging
import uuid

import httpx

from sqlalchemy.ext.asyncio import AsyncSession

from app.services.ai_client import AIClient

logger = logging.getLogger(__name__)

OPENAI_TRANSCRIBE_ENDPOINT = "https://api.openai.com/v1/audio/transcriptions"
OPENAI_TRANSCRIBE_MODEL = "gpt-4o-mini-transcribe"


async def transcribe_audio(
    db: AsyncSession,
    workspace_id: uuid.UUID,
    file_bytes: bytes,
    filename: str,
    mime_type: str | None = None,
    language_hint: str | None = None,
) -> str:
    client = AIClient(db)
    api_key = await client._get_openai_key(workspace_id)

    headers = {"Authorization": f"Bearer {api_key}"}
    files = {
        "file": (
            filename,
            file_bytes,
            mime_type or "application/octet-stream",
        )
    }
    data = {"model": OPENAI_TRANSCRIBE_MODEL}
    # When no language is provided, the model auto-detects it.
    if language_hint:
        data["language"] = language_hint

    timeout = httpx.Timeout(300.0)
    async with httpx.AsyncClient(timeout=timeout) as http_client:
        response = await http_client.post(
            OPENAI_TRANSCRIBE_ENDPOINT,
            headers=headers,
            files=files,
            data=data,
        )

    if response.status_code >= 400:
        snippet = response.text[:300]
        logger.warning("Transcription failed: %s", snippet)
        raise RuntimeError(f"Transcription API error: {snippet}")

    payload = response.json()
    text = payload.get("text")
    if not isinstance(text, str):
        return ""
    return text
