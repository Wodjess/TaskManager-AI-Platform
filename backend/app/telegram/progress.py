from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass

from telegram import Message
from telegram.constants import ChatAction
from telegram.ext import ContextTypes

logger = logging.getLogger(__name__)


@dataclass
class ToolUsageEntry:
    label: str
    status: str


def format_progress_message(tool_usage: list[ToolUsageEntry]) -> str:
    base = "🤔 Обрабатываю запрос..."
    if not tool_usage:
        return base
    lines = [base, "", "Использовал инструменты:"]
    for item in tool_usage:
        lines.append(f"{item.label}: {item.status}")
    return "\n".join(lines)


async def edit_progress_message(message: Message, tool_usage: list[ToolUsageEntry]) -> None:
    try:
        await message.edit_text(format_progress_message(tool_usage))
    except Exception:
        logger.debug("Failed to edit progress message", exc_info=True)


async def typing_loop(
    context: ContextTypes.DEFAULT_TYPE,
    chat_id: int,
    stop_event: asyncio.Event,
    interval: float = 4.0,
) -> None:
    try:
        while not stop_event.is_set():
            await context.bot.send_chat_action(chat_id=chat_id, action=ChatAction.TYPING)
            try:
                await asyncio.wait_for(stop_event.wait(), timeout=interval)
            except asyncio.TimeoutError:
                continue
    except Exception:
        logger.debug("Typing loop stopped due to error", exc_info=True)
