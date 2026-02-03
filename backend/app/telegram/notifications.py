from __future__ import annotations

import os
import uuid
import logging

from telegram import Bot
from telegram.helpers import escape_markdown
from sqlalchemy import select

from app.db.models.telegram_user import TelegramUser
from app.db.session import SessionLocal as async_session_maker

logger = logging.getLogger(__name__)

TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "")


async def get_telegram_id_for_user(user_id: uuid.UUID) -> int | None:
    async with async_session_maker() as db:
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
