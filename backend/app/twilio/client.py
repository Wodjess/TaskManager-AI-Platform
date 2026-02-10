from __future__ import annotations

import base64
import logging
from typing import Iterable

import httpx
import json

from app.core.config import settings

logger = logging.getLogger(__name__)


def _ensure_whatsapp_prefix(value: str) -> str:
    value = (value or "").strip()
    if not value:
        return value
    if value.startswith("whatsapp:"):
        return value
    if value.startswith("+"):
        return f"whatsapp:{value}"
    return f"whatsapp:+{value}"


def _get_twilio_auth() -> tuple[str, str, str, str]:
    return (
        settings.twilio_account_sid,
        settings.twilio_auth_token,
        settings.twilio_whatsapp_sender,
        settings.twilio_messaging_service_sid,
    )


def _basic_auth_header(account_sid: str, auth_token: str) -> str:
    token = f"{account_sid}:{auth_token}".encode("utf-8")
    return base64.b64encode(token).decode("utf-8")


async def send_whatsapp_message(
    *,
    to_number: str,
    body: str,
    media_urls: Iterable[str] | None = None,
    content_sid: str | None = None,
    content_variables: dict[str, str] | None = None,
    throttle: callable | None = None,
) -> bool:
    account_sid, auth_token, sender, messaging_service_sid = _get_twilio_auth()
    if not account_sid or not auth_token:
        logger.warning("Twilio credentials not configured, skipping WhatsApp send")
        return False

    if throttle is not None:
        try:
            await throttle()
        except Exception:
            logger.debug("Failed to apply Twilio throttle", exc_info=True)

    to_value = _ensure_whatsapp_prefix(to_number)
    if not to_value:
        return False

    data: list[tuple[str, str]] = [("To", to_value)]
    if content_sid:
        data.append(("ContentSid", content_sid))
        if content_variables is not None:
            data.append(
                (
                    "ContentVariables",
                    json.dumps(content_variables, ensure_ascii=False),
                )
            )
    else:
        data.append(("Body", body or ""))
    if messaging_service_sid:
        data.append(("MessagingServiceSid", messaging_service_sid))
    else:
        from_value = _ensure_whatsapp_prefix(sender)
        if not from_value:
            logger.warning("TWILIO_WHATSAPP_SENDER not set")
            return False
        data.append(("From", from_value))

    if media_urls and not content_sid:
        for url in media_urls:
            if url:
                data.append(("MediaUrl", url))

    url = f"https://api.twilio.com/2010-04-01/Accounts/{account_sid}/Messages.json"
    headers = {"Authorization": f"Basic {_basic_auth_header(account_sid, auth_token)}"}

    timeout = httpx.Timeout(30.0)
    async with httpx.AsyncClient(timeout=timeout) as http_client:
        response = await http_client.post(url, data=data, headers=headers)

    if response.status_code >= 400:
        logger.warning("Twilio send failed: %s", response.text[:300])
        return False
    return True
