from __future__ import annotations

import html
import re


def normalize_newlines(text: str | None) -> str | None:
    if text is None:
        return None
    if not text:
        return text
    # Convert literal "\n" sequences from AI/tool output into real newlines.
    return text.replace("\\r\\n", "\n").replace("\\n", "\n").replace("\\r", "\n")


def clean_markdown_lines(text: str) -> str:
    lines = text.splitlines()
    cleaned: list[str] = []
    for line in lines:
        # Strip headings like "# Title" while keeping text.
        line = re.sub(r"^(\s*)#{1,6}\s+", r"\1", line)
        # Strip blockquote markers while keeping text.
        line = re.sub(r"^\s*>\s?", "", line)
        # Drop horizontal rules entirely.
        if re.match(r"^\s*([-*_])\1\1+\s*$", line):
            continue
        cleaned.append(line)
    return "\n".join(cleaned)


def markdown_to_telegram_html(text: str) -> str:
    if not text:
        return ""

    text = clean_markdown_lines(text)

    code_blocks: list[str] = []
    inline_codes: list[str] = []

    def repl_code_block(match: re.Match) -> str:
        code = match.group(1) or ""
        code_blocks.append(f"<pre><code>{html.escape(code)}</code></pre>")
        return f"@@CODEBLOCK{len(code_blocks) - 1}@@"

    text = re.sub(r"```(?:[\w+-]+)?\n([\s\S]*?)```", repl_code_block, text)

    def repl_inline_code(match: re.Match) -> str:
        code = match.group(1) or ""
        inline_codes.append(f"<code>{html.escape(code)}</code>")
        return f"@@CODEINLINE{len(inline_codes) - 1}@@"

    text = re.sub(r"`([^`\n]+)`", repl_inline_code, text)

    text = html.escape(text)

    def repl_link(match: re.Match) -> str:
        label = match.group(1)
        url = (match.group(2) or "").strip()
        if not (url.startswith("http://") or url.startswith("https://")):
            return label
        return f"<a href=\"{html.escape(url)}\">{label}</a>"

    text = re.sub(r"\[([^\]]+)]\(([^)]+)\)", repl_link, text)

    text = re.sub(r"\*\*\*([^*\n]+)\*\*\*", r"<b><i>\1</i></b>", text)
    text = re.sub(r"___([^_\n]+)___", r"<b><i>\1</i></b>", text)
    text = re.sub(r"\*\*([^*\n]+)\*\*", r"<b>\1</b>", text)
    text = re.sub(r"__([^_\n]+)__", r"<b>\1</b>", text)
    text = re.sub(r"(?<!\*)\*([^*\n]+)\*(?!\*)", r"<i>\1</i>", text)
    text = re.sub(r"(?<!_)_([^_\n]+)_(?!_)", r"<i>\1</i>", text)
    text = re.sub(r"~~([^~\n]+)~~", r"<s>\1</s>", text)

    for idx, block in enumerate(code_blocks):
        text = text.replace(f"@@CODEBLOCK{idx}@@", block)
    for idx, block in enumerate(inline_codes):
        text = text.replace(f"@@CODEINLINE{idx}@@", block)

    return text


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
