from __future__ import annotations

import logging

from fastapi import APIRouter, Request, Response, status

from app.core.config import settings
from app.twilio.bot import handle_incoming_message, validate_twilio_signature

router = APIRouter(prefix="/twilio", tags=["twilio"])
logger = logging.getLogger(__name__)


def _mask_value(value: str | None) -> str:
    if not value:
        return ""
    clean = value.replace("whatsapp:", "")
    if len(clean) <= 4:
        return clean
    return f"{'*' * (len(clean) - 4)}{clean[-4:]}"


@router.post("/whatsapp")
async def twilio_whatsapp_webhook(request: Request) -> Response:
    form = await request.form()
    form_dict = {key: str(value) for key, value in form.items()}
    if logger.isEnabledFor(logging.INFO):
        body = (form_dict.get("Body") or "").strip()
        body_lower = body.lower()
        if body_lower in {"/start", "start", "/login", "login", "/logout", "logout", "/help", "help"}:
            body_marker = body_lower
        else:
            body_marker = "<redacted>"
        logger.info(
            "Twilio inbound: wa_id=%s from=%s body=%s body_len=%s num_media=%s",
            _mask_value(form_dict.get("WaId")),
            _mask_value(form_dict.get("From")),
            body_marker,
            len(body),
            form_dict.get("NumMedia"),
        )

    if settings.twilio_verify_signature:
        signature = request.headers.get("X-Twilio-Signature")
        if not validate_twilio_signature(
            request=request,
            form=form_dict,
            signature=signature,
        ):
            return Response(status_code=status.HTTP_403_FORBIDDEN)

    twiml = await handle_incoming_message(form_dict)
    if logger.isEnabledFor(logging.INFO):
        logger.info("Twilio response length=%s", len(twiml or ""))
    return Response(content=twiml, media_type="text/xml")
