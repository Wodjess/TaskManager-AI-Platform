from __future__ import annotations

import hashlib
import logging
import os
import secrets
import smtplib
import ssl
from email.message import EmailMessage

from starlette.concurrency import run_in_threadpool

from app.core.config import settings

logger = logging.getLogger(__name__)

SMTP_HOST = os.getenv("SMTP_HOST", "mail.forecasto.ru")
SMTP_PORT = int(os.getenv("SMTP_PORT", "587"))
SMTP_USER = os.getenv("SMTP_USER", "identity@forecasto.ru")
SMTP_PASS = os.getenv("SMTP_PASS", "REDACTED_SMTP_PASSWORD")
MAIL_FROM = os.getenv("MAIL_FROM", "Forecasto <identity@forecasto.ru>")
MAIL_SUBJECT = os.getenv("MAIL_SUBJECT", "Подтверждение email")


def hash_invitation_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def generate_invitation_token() -> tuple[str, str]:
    token = secrets.token_urlsafe(32)
    return token, hash_invitation_token(token)


def _resolve_app_base_url() -> str:
    env_url = os.getenv("APP_BASE_URL") or os.getenv("FRONTEND_URL")
    base_url = (env_url or settings.app_base_url or "").strip()
    if not base_url:
        base_url = "https://swifttask.ru"
    return base_url.rstrip("/")


def build_invitation_link(token: str) -> str:
    base_url = _resolve_app_base_url()
    return f"{base_url}/auth?invite={token}"


def _build_invitation_message(workspace_name: str, invite_url: str) -> tuple[str, str, str]:
    subject = MAIL_SUBJECT
    safe_workspace = workspace_name or "ваш workspace"
    text = (
        "Здравствуйте!\n\n"
        f"Вас приглашают присоединиться к workspace \"{safe_workspace}\" в Swift Task.\n"
        "Чтобы подтвердить, что вы хотите работать именно в этом workspace, перейдите по ссылке:\n\n"
        f"{invite_url}\n\n"
        "Если вы не ожидали это письмо, просто проигнорируйте его."
    )
    html = (
        "<div style=\"font-family: Arial, sans-serif; line-height: 1.5;\">"
        "<p>Здравствуйте!</p>"
        f"<p>Вас приглашают присоединиться к workspace <strong>{safe_workspace}</strong> в Swift Task.</p>"
        "<p>Чтобы подтвердить, что вы хотите работать именно в этом workspace, нажмите кнопку:</p>"
        f"<p><a href=\"{invite_url}\" "
        "style=\"display:inline-block;padding:12px 18px;background:#1f6feb;color:#fff;"
        "text-decoration:none;border-radius:6px;\">Подтвердить приглашение</a></p>"
        f"<p>Или откройте ссылку в браузере: <a href=\"{invite_url}\">{invite_url}</a></p>"
        "<p>Если вы не ожидали это письмо, просто проигнорируйте его.</p>"
        "</div>"
    )
    return subject, text, html


def _send_email_sync(to_email: str, subject: str, text: str, html: str) -> None:
    if not SMTP_HOST or not SMTP_USER or not SMTP_PASS:
        raise RuntimeError("SMTP is not configured")

    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = MAIL_FROM
    msg["To"] = to_email
    msg.set_content(text)
    if html:
        msg.add_alternative(html, subtype="html")

    context = ssl.create_default_context()
    with smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=30) as server:
        server.ehlo()
        server.starttls(context=context)
        server.login(SMTP_USER, SMTP_PASS)
        server.send_message(msg)


async def send_invitation_email(to_email: str, workspace_name: str, token: str) -> None:
    invite_url = build_invitation_link(token)
    subject, text, html = _build_invitation_message(workspace_name, invite_url)
    try:
        await run_in_threadpool(_send_email_sync, to_email, subject, text, html)
    except Exception:
        logger.exception("Failed to send invitation email to %s", to_email)
        raise
