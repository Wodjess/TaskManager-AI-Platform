from __future__ import annotations

import asyncio
import base64
import hmac
import hashlib
import os
import time
import uuid
from dataclasses import dataclass, field

import httpx
from fastapi import Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.security import verify_password
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.workspace_member import WorkspaceMember
from app.db.models.whatsapp_user import WhatsAppUser
from app.db.models.app_role import AppRole
from app.db.session import SessionLocal as async_session_maker
from app.twilio.admin_chat import (
    process_admin_message,
    process_admin_document,
    handle_task_confirmation,
    handle_task_cancellation,
)
from app.twilio.user_chat import process_user_message
from app.twilio.voice_transcription import transcribe_audio


AUTH_TTL_SECONDS = 300
MAX_AUTH_ATTEMPTS = 5
LOCKOUT_SECONDS = 900


@dataclass
class PendingAuth:
    step: str
    email: str = ""
    created_at: float = field(default_factory=time.time)


@dataclass
class AuthAttempts:
    count: int = 0
    first_attempt: float = field(default_factory=time.time)
    lockout_until: float = 0


@dataclass
class IncomingMedia:
    url: str
    content_type: str | None = None


_pending_auth: dict[str, PendingAuth] = {}
_auth_attempts: dict[str, AuthAttempts] = {}


def _twiml_message(text: str | None) -> str:
    if not text:
        return "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response></Response>"
    safe_text = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    return (
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>"
        f"<Response><Message>{safe_text}</Message></Response>"
    )


async def _reply_text(to_number: str, text: str | None) -> str:
    if not text:
        return _twiml_message(None)
    if settings.twilio_reply_via_rest and to_number:
        from app.twilio.client import send_whatsapp_message

        asyncio.create_task(send_whatsapp_message(to_number=to_number, body=text))
        return _twiml_message(None)
    return _twiml_message(text)


def _cleanup_expired_auth() -> None:
    now = time.time()
    expired = [tid for tid, auth in _pending_auth.items() if now - auth.created_at > AUTH_TTL_SECONDS]
    for tid in expired:
        del _pending_auth[tid]
    expired_attempts = [
        tid
        for tid, att in _auth_attempts.items()
        if att.lockout_until > 0 and now > att.lockout_until
    ]
    for tid in expired_attempts:
        del _auth_attempts[tid]


def _is_locked_out(wa_id: str) -> bool:
    att = _auth_attempts.get(wa_id)
    if not att:
        return False
    if att.lockout_until > 0 and time.time() < att.lockout_until:
        return True
    if att.lockout_until > 0 and time.time() >= att.lockout_until:
        del _auth_attempts[wa_id]
    return False


def _record_failed_attempt(wa_id: str) -> int:
    att = _auth_attempts.get(wa_id)
    if not att:
        att = AuthAttempts()
        _auth_attempts[wa_id] = att
    att.count += 1
    if att.count >= MAX_AUTH_ATTEMPTS:
        att.lockout_until = time.time() + LOCKOUT_SECONDS
        if wa_id in _pending_auth:
            del _pending_auth[wa_id]
        return 0
    return MAX_AUTH_ATTEMPTS - att.count


def _clear_attempts(wa_id: str) -> None:
    if wa_id in _auth_attempts:
        del _auth_attempts[wa_id]


def _clean_number(value: str) -> str:
    value = (value or "").strip()
    if value.startswith("whatsapp:"):
        value = value[len("whatsapp:") :]
    return value


def _parse_media(form: dict[str, str]) -> list[IncomingMedia]:
    try:
        num_media = int(form.get("NumMedia", "0") or 0)
    except ValueError:
        num_media = 0
    media: list[IncomingMedia] = []
    for idx in range(num_media):
        url = form.get(f"MediaUrl{idx}")
        if not url:
            continue
        media.append(
            IncomingMedia(
                url=url,
                content_type=form.get(f"MediaContentType{idx}"),
            )
        )
    return media


def _is_audio_media(media: IncomingMedia) -> bool:
    if media.content_type and media.content_type.startswith("audio/"):
        return True
    url_lower = media.url.lower()
    return url_lower.endswith(".ogg") or url_lower.endswith(".opus") or url_lower.endswith(".mp3")


def _guess_filename(media: IncomingMedia) -> str:
    base = f"whatsapp_{uuid.uuid4().hex}"
    if media.content_type:
        if "/" in media.content_type:
            ext = media.content_type.split("/")[-1].strip()
            if ext:
                return f"{base}.{ext}"
    url = media.url
    if "." in url.rsplit("/", 1)[-1]:
        ext = url.rsplit(".", 1)[-1]
        if len(ext) <= 6:
            return f"{base}.{ext}"
    return base


async def get_whatsapp_user(
    db: AsyncSession,
    wa_id: str,
    phone_number: str | None = None,
) -> WhatsAppUser | None:
    result = await db.execute(select(WhatsAppUser).where(WhatsAppUser.wa_id == wa_id))
    wa_user = result.scalars().first()
    if wa_user or not phone_number:
        return wa_user
    result = await db.execute(
        select(WhatsAppUser).where(WhatsAppUser.phone_number == phone_number)
    )
    return result.scalars().first()


async def get_user_role(
    db: AsyncSession, user_id: uuid.UUID, workspace_id: uuid.UUID
) -> AppRole | None:
    result = await db.execute(
        select(WorkspaceMember.role).where(
            WorkspaceMember.user_id == user_id,
            WorkspaceMember.workspace_id == workspace_id,
        )
    )
    row = result.first()
    return row[0] if row else None


async def is_admin(db: AsyncSession, user_id: uuid.UUID, workspace_id: uuid.UUID) -> bool:
    role = await get_user_role(db, user_id, workspace_id)
    if role is None:
        return False
    return role in (AppRole.ADMIN, AppRole.SUPER_ADMIN, AppRole.WORKSPACE_ADMIN)


def _get_twilio_auth() -> tuple[str, str]:
    account_sid = os.getenv("TWILIO_ACCOUNT_SID", "").strip() or settings.twilio_account_sid
    auth_token = os.getenv("TWILIO_AUTH_TOKEN", "").strip() or settings.twilio_auth_token
    return account_sid, auth_token


def _request_url_for_signature(request: Request) -> str:
    if settings.twilio_webhook_base_url:
        base = settings.twilio_webhook_base_url.rstrip("/")
        path = request.url.path
        query = f"?{request.url.query}" if request.url.query else ""
        return f"{base}{path}{query}"
    return str(request.url)


def validate_twilio_signature(
    *,
    request: Request,
    form: dict[str, str],
    signature: str | None,
) -> bool:
    if not signature:
        return False

    account_sid, auth_token = _get_twilio_auth()
    if not account_sid or not auth_token:
        return False

    url = _request_url_for_signature(request)
    signature_base = url + "".join(f"{key}{form[key]}" for key in sorted(form.keys()))

    digest = hmac.new(auth_token.encode("utf-8"), signature_base.encode("utf-8"), hashlib.sha1).digest()
    computed = base64.b64encode(digest).decode("utf-8")
    return hmac.compare_digest(computed, signature)


async def _download_media(media: IncomingMedia) -> bytes:
    account_sid, auth_token = _get_twilio_auth()
    if not account_sid or not auth_token:
        raise RuntimeError("Twilio credentials not configured")

    timeout = httpx.Timeout(60.0)
    async with httpx.AsyncClient(timeout=timeout, auth=(account_sid, auth_token)) as client:
        response = await client.get(media.url)
        if response.status_code >= 400:
            raise RuntimeError(f"Failed to download media: {response.text[:200]}")
        return response.content


async def start_command(wa_id: str, from_number: str | None = None) -> str:
    async with async_session_maker() as db:
        wa_user = await get_whatsapp_user(db, wa_id, from_number)

    if wa_user:
        return (
            "Вы уже авторизованы! Напишите сообщение для общения с AI-помощником.\n\n"
            "Команды:\n"
            "login - Войти\n"
            "logout - Выйти\n"
            "help - Справка"
        )
    return (
        "Добро пожаловать в SwiftTask Bot!\n\n"
        "Для авторизации напишите:\n"
        "login\n\n"
        "Затем введите email и пароль от вашего аккаунта SwiftTask."
    )


async def login_command(wa_id: str) -> str:
    _cleanup_expired_auth()

    if _is_locked_out(wa_id):
        return "Слишком много неудачных попыток. Попробуйте через 15 минут."

    async with async_session_maker() as db:
        wa_user = await get_whatsapp_user(db, wa_id)

    if wa_user:
        return "Вы уже авторизованы! Используйте logout для выхода."

    _pending_auth[wa_id] = PendingAuth(step="email")
    return "Введите ваш email:"


async def logout_command(wa_id: str) -> str:
    async with async_session_maker() as db:
        wa_user = await get_whatsapp_user(db, wa_id)
        if wa_user:
            await db.delete(wa_user)
            await db.commit()
            return "Вы успешно вышли из аккаунта."
    return "Вы не авторизованы."


async def help_command(wa_id: str) -> str:
    async with async_session_maker() as db:
        wa_user = await get_whatsapp_user(db, wa_id)

    if not wa_user:
        return "SwiftTask Bot\n\nДля начала работы авторизуйтесь командой login"

    async with async_session_maker() as db:
        user_is_admin = await is_admin(db, wa_user.user_id, wa_user.workspace_id)

    if user_is_admin:
        return (
            "SwiftTask Bot - Режим администратора\n\n"
            "Вы можете:\n"
            "- Отправлять сообщения для создания задач (Creation Space)\n"
            "- Прикреплять файлы для анализа\n"
            "- Подтверждать создание задач\n\n"
            "Инструменты AI:\n"
            "- Поиск в документации\n"
            "- Поиск в интернете\n"
            "- Анализ сотрудников и задач\n"
            "- Поиск по коду в репозиториях"
        )
    return (
        "SwiftTask Bot - Режим исполнителя\n\n"
        "Вы можете:\n"
        "- Получать уведомления о новых задачах\n"
        "- Задавать вопросы AI-помощнику\n\n"
        "Инструменты AI:\n"
        "- Поиск в документации\n"
        "- Поиск в интернете\n"
        "- Поиск по вашим задачам"
    )


async def handle_auth_flow(
    *,
    wa_id: str,
    phone_number: str,
    profile_name: str | None,
    text: str,
) -> str:
    _cleanup_expired_auth()

    if _is_locked_out(wa_id):
        return "Слишком много неудачных попыток. Попробуйте через 15 минут."

    auth_state = _pending_auth.get(wa_id)
    if not auth_state:
        return "Сессия истекла. Используйте login"

    if auth_state.step == "email":
        auth_state.email = text.strip()
        auth_state.step = "password"
        return "Введите ваш пароль:"

    if auth_state.step == "password":
        email = auth_state.email
        password = text.strip()

        async with async_session_maker() as db:
            result = await db.execute(select(AuthCredentials).where(AuthCredentials.email == email))
            user = result.scalars().first()

            if not user or not verify_password(password, user.password_hash):
                remaining = _record_failed_attempt(wa_id)
                if remaining > 0:
                    message = (
                        f"Неверный email или пароль. Осталось попыток: {remaining}. "
                        "Используйте login"
                    )
                else:
                    message = "Слишком много неудачных попыток. Попробуйте через 15 минут."
                if wa_id in _pending_auth:
                    del _pending_auth[wa_id]
                return message

            workspace_id = await WorkspaceMember.fetch_primary_workspace(db, user.id)
            if not workspace_id:
                del _pending_auth[wa_id]
                return "У вас нет доступа к рабочему пространству. Обратитесь к администратору."

            existing = await get_whatsapp_user(db, wa_id)
            if existing:
                await db.delete(existing)

            wa_user = WhatsAppUser(
                wa_id=wa_id,
                phone_number=phone_number,
                user_id=user.id,
                workspace_id=uuid.UUID(workspace_id),
                whatsapp_name=profile_name,
            )
            db.add(wa_user)
            await db.commit()

        del _pending_auth[wa_id]
        _clear_attempts(wa_id)

        async with async_session_maker() as db:
            user_is_admin = await is_admin(db, user.id, uuid.UUID(workspace_id))
        role_text = "администратора" if user_is_admin else "исполнителя"

        return (
            f"Авторизация успешна! Вы вошли как {role_text}.\n\n"
            "Теперь вы можете отправлять сообщения AI-помощнику.\n"
            "Используйте help для справки."
        )

    return "Сессия истекла. Используйте login"


async def _process_media_message(
    wa_user: WhatsAppUser,
    body: str,
    media: IncomingMedia,
) -> None:
    if _is_audio_media(media):
        try:
            file_bytes = await _download_media(media)
            filename = _guess_filename(media)
            async with async_session_maker() as db:
                transcript = await transcribe_audio(
                    db=db,
                    workspace_id=wa_user.workspace_id,
                    file_bytes=file_bytes,
                    filename=filename,
                    mime_type=media.content_type,
                )
        except Exception as exc:
            await send_error_message(
                wa_user.phone_number, f"Ошибка распознавания голоса: {str(exc)[:200]}"
            )
            return

        final_text = body.strip()
        if transcript.strip():
            final_text = f"{final_text}\n\n{transcript}" if final_text else transcript
        if not final_text:
            await send_error_message(wa_user.phone_number, "Не удалось распознать речь. Попробуйте еще раз.")
            return

        await _process_text_message(wa_user, final_text)
        return

    if not await _is_admin_user(wa_user):
        await send_error_message(wa_user.phone_number, "Загрузка файлов доступна только администраторам.")
        return

    try:
        file_bytes = await _download_media(media)
    except Exception as exc:
        await send_error_message(wa_user.phone_number, f"Ошибка загрузки файла: {str(exc)[:200]}")
        return

    filename = _guess_filename(media)
    await process_admin_document(wa_user, filename, file_bytes)


async def _is_admin_user(wa_user: WhatsAppUser) -> bool:
    async with async_session_maker() as db:
        return await is_admin(db, wa_user.user_id, wa_user.workspace_id)


async def _process_text_message(wa_user: WhatsAppUser, text: str) -> None:
    if await _is_admin_user(wa_user):
        await process_admin_message(wa_user, text)
    else:
        await process_user_message(wa_user, text)


async def send_error_message(to_number: str, message: str) -> None:
    from app.twilio.client import send_whatsapp_message

    await send_whatsapp_message(to_number=to_number, body=message)


async def handle_incoming_message(form: dict[str, str]) -> str:
    wa_id = (form.get("WaId") or "").strip()
    from_number = _clean_number(form.get("From", ""))
    profile_name = form.get("ProfileName") or None
    body = (form.get("Body") or "").strip()

    if not wa_id:
        wa_id = from_number
    if not wa_id:
        return _reply_text(from_number, "Не удалось определить отправителя.")

    text_lower = body.lower()

    if text_lower in {"/start", "start"}:
        return await _reply_text(from_number, await start_command(wa_id, from_number))
    if text_lower in {"/login", "login"}:
        return await _reply_text(from_number, await login_command(wa_id))
    if text_lower in {"/logout", "logout"}:
        return await _reply_text(from_number, await logout_command(wa_id))
    if text_lower in {"/help", "help"}:
        return await _reply_text(from_number, await help_command(wa_id))

    if wa_id in _pending_auth:
        return await _reply_text(
            from_number,
            await handle_auth_flow(
                wa_id=wa_id,
                phone_number=from_number,
                profile_name=profile_name,
                text=body,
            ),
        )

    async with async_session_maker() as db:
        wa_user = await get_whatsapp_user(db, wa_id)

    if not wa_user:
        return await _reply_text(from_number, "Вы не авторизованы. Используйте login для входа.")

    media_items = _parse_media(form)
    if media_items:
        media = media_items[0]
        asyncio.create_task(_process_media_message(wa_user, body, media))
        return await _reply_text(from_number, "Запрос обрабатывается...")

    if text_lower.startswith("confirm ") or text_lower.startswith("cancel "):
        parts = text_lower.split()
        if len(parts) >= 2:
            confirmation_id = parts[1].strip()
            if not await _is_admin_user(wa_user):
                return await _reply_text(from_number, "Недостаточно прав для подтверждения задачи.")

            if text_lower.startswith("confirm "):
                asyncio.create_task(handle_task_confirmation(wa_user, confirmation_id))
            else:
                asyncio.create_task(handle_task_cancellation(wa_user, confirmation_id))
            return await _reply_text(from_number, "Запрос обрабатывается...")

    if not body:
        return await _reply_text(from_number, "Пустое сообщение.")

    # Process normal message in background
    asyncio.create_task(_process_text_message(wa_user, body))
    return await _reply_text(from_number, "Запрос обрабатывается...")
