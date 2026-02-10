from __future__ import annotations

from fastapi import APIRouter, Request, Response, status

from app.core.config import settings
from app.twilio.bot import handle_incoming_message, validate_twilio_signature

router = APIRouter(prefix="/twilio", tags=["twilio"])


@router.post("/whatsapp")
async def twilio_whatsapp_webhook(request: Request) -> Response:
    form = await request.form()
    form_dict = {key: str(value) for key, value in form.items()}

    if settings.twilio_verify_signature:
        signature = request.headers.get("X-Twilio-Signature")
        if not validate_twilio_signature(
            request=request,
            form=form_dict,
            signature=signature,
        ):
            return Response(status_code=status.HTTP_403_FORBIDDEN)

    twiml = await handle_incoming_message(form_dict)
    return Response(content=twiml, media_type="application/xml")
