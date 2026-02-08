from __future__ import annotations

import os
import uuid
import logging
import asyncio

from telegram import Bot
from telegram.helpers import escape_markdown
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import settings
from app.db.models.telegram_user import TelegramUser
from app.db.session import _normalize_database_url

logger = logging.getLogger(__name__)

TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "")

_engine_by_loop: dict[int, object] = {}
_sessionmaker_by_loop: dict[int, async_sessionmaker[AsyncSession]] = {}


def _get_sessionmaker() -> async_sessionmaker[AsyncSession]:
    loop_id = id(asyncio.get_running_loop())
    sessionmaker = _sessionmaker_by_loop.get(loop_id)
    if sessionmaker:
        return sessionmaker

    database_url = _normalize_database_url(settings.database_url)
    engine = create_async_engine(
        database_url,
        pool_pre_ping=True,
        echo=settings.sql_echo,
        poolclass=NullPool,
    )
    sessionmaker = async_sessionmaker(
        engine,
        expire_on_commit=False,
        class_=AsyncSession,
    )
    _engine_by_loop[loop_id] = engine
    _sessionmaker_by_loop[loop_id] = sessionmaker
    return sessionmaker


async def get_telegram_id_for_user(user_id: uuid.UUID) -> int | None:
    async with _get_sessionmaker()() as db:
        result = await db.execute(
            select(TelegramUser.telegram_id).where(TelegramUser.user_id == user_id)
        )
        row = result.first()
        return row[0] if row else None


async def notify_user_new_task(
    user_id: uuid.UUID,
    task_title: str,
    task_description: str,
) -> bool:
    if not TELEGRAM_BOT_TOKEN:
        logger.warning("TELEGRAM_BOT_TOKEN not set, skipping notification")
        return False

    telegram_id = await get_telegram_id_for_user(user_id)
    if not telegram_id:
        logger.info(f"User {user_id} not linked to Telegram")
        return False

    try:
        bot = Bot(token=TELEGRAM_BOT_TOKEN)
        
        description_preview = task_description[:300] + "..." if len(task_description) > 300 else task_description
        safe_title = escape_markdown(task_title or "", version=1)
        safe_description = escape_markdown(description_preview or "", version=1)
        
        message = (
            f"📋 *Новая задача!*\n\n"
            f"*{safe_title}*\n\n"
            f"{safe_description}\n\n"
            f"Откройте SwiftTask для подробностей."
        )
        
        await bot.send_message(
            chat_id=telegram_id,
            text=message,
            parse_mode="Markdown",
        )
        
        logger.info(f"Notification sent to user {user_id} (telegram: {telegram_id})")
        return True
        
    except Exception as e:
        logger.error(f"Failed to send notification to {telegram_id}: {e}")
        return False


async def notify_task_status_changed(
    user_id: uuid.UUID,
    task_title: str,
    old_status: str,
    new_status: str,
) -> bool:
    if not TELEGRAM_BOT_TOKEN:
        return False
    telegram_id = await get_telegram_id_for_user(user_id)
    if not telegram_id:
        return False

    status_emoji = {
        "pending": "⏳",
        "in_progress": "🔄",
        "completed": "✅",
    }

    try:
        bot = Bot(token=TELEGRAM_BOT_TOKEN)
        
        safe_title = escape_markdown(task_title or "", version=1)
        message = (
            f"🔔 *Статус задачи изменён*\n\n"
            f"*{safe_title}*\n\n"
            f"{status_emoji.get(old_status, '📋')} {old_status} → "
            f"{status_emoji.get(new_status, '📋')} {new_status}"
        )
        
        await bot.send_message(
            chat_id=telegram_id,
            text=message,
            parse_mode="Markdown",
        )
        
        return True
        
    except Exception as e:
        logger.error(f"Failed to send status notification to {telegram_id}: {e}")
        return False


async def notify_admin_task_completed(
    user_id: uuid.UUID,
    task_title: str,
    completed_by: str | None = None,
    task_description: str | None = None,
) -> bool:
    if not TELEGRAM_BOT_TOKEN:
        return False

    telegram_id = await get_telegram_id_for_user(user_id)
    if not telegram_id:
        return False

    try:
        bot = Bot(token=TELEGRAM_BOT_TOKEN)

        safe_title = escape_markdown(task_title or "", version=1)
        message_lines = ["✅ *Задача завершена*", "", f"*{safe_title}*"]

        if completed_by:
            safe_completed_by = escape_markdown(completed_by, version=1)
            message_lines.append("")
            message_lines.append(f"Исполнитель: {safe_completed_by}")

        if task_description:
            preview = task_description[:300] + "..." if len(task_description) > 300 else task_description
            safe_description = escape_markdown(preview, version=1)
            message_lines.append("")
            message_lines.append(safe_description)

        message_lines.append("")
        message_lines.append("Откройте SwiftTask для подробностей.")

        await bot.send_message(
            chat_id=telegram_id,
            text="\n".join(message_lines),
            parse_mode="Markdown",
        )

        return True

    except Exception as e:
        logger.error(f"Failed to send completion notification to {telegram_id}: {e}")
        return False
