from __future__ import annotations

import re


def normalize_newlines(text: str | None) -> str | None:
    if text is None:
        return None
    if not text:
        return text
    return text.replace("\\r\\n", "\n").replace("\\n", "\n").replace("\\r", "\n")


def clean_markdown_lines(text: str) -> str:
    lines = text.splitlines()
    cleaned: list[str] = []
    for line in lines:
        line = re.sub(r"^(\s*)#{1,6}\s+", r"\1", line)
        line = re.sub(r"^\s*>\s?", "", line)
        if re.match(r"^\s*([-*_])\1\1+\s*$", line):
            continue
        line = re.sub(r"^\s*[-*+]\s+", "• ", line)
        cleaned.append(line)
    return "\n".join(cleaned)


def markdown_to_whatsapp_text(text: str) -> str:
    if not text:
        return ""

    text = normalize_newlines(text) or ""
    text = clean_markdown_lines(text)

    text = re.sub(r"\[([^\]]+)\]\((https?://[^)]+)\)", r"\1 (\2)", text)
    text = re.sub(r"~~(.*?)~~", r"\1", text)
    text = re.sub(r"(\*\*|__)(.*?)\1", r"\2", text)
    text = re.sub(r"(\*|_)(.*?)\1", r"\2", text)
    text = re.sub(r"`{1,3}([^`]+)`{1,3}", r"\1", text)

    return text.strip()


def split_markdown_chunks(text: str, max_len: int = 3500) -> list[str]:
    if not text:
        return []
    chunks: list[str] = []
    buf = ""
    in_code = False
    for line in text.splitlines(keepends=True):
        if line.strip().startswith("```"):
            in_code = not in_code
        if buf and len(buf) + len(line) > max_len:
            if in_code:
                buf += "```\n"
                chunks.append(buf)
                buf = "```\n" + line
            else:
                chunks.append(buf)
                buf = line
        else:
            buf += line
    if buf:
        if in_code:
            buf += "\n```"
        chunks.append(buf)
    return chunks
