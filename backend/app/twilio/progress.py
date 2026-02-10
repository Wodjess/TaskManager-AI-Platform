from __future__ import annotations

from dataclasses import dataclass


@dataclass
class ToolUsageEntry:
    label: str
    status: str


def format_progress_message(tool_usage: list[ToolUsageEntry]) -> str:
    base = "Запрос обрабатывается..."
    if not tool_usage:
        return base
    lines = [base, "", "Использованные инструменты:"]
    for item in tool_usage:
        lines.append(f"{item.label}: {item.status}")
    return "\n".join(lines)


async def edit_progress_message(_message, _tool_usage: list[ToolUsageEntry]) -> None:
    # WhatsApp does not support message edits; this is a no-op.
    return None
