from __future__ import annotations

import html
import re

from markdown_it import MarkdownIt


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

    text = normalize_newlines(text) or ""
    text = clean_markdown_lines(text)

    env: dict[str, list[dict[str, int | str]] | list[bool]] = {}
    return _MD.render(text, env)


_ALLOWED_LINK_SCHEMES = ("http://", "https://")


def _get_list_stack(env: dict) -> list[dict[str, int | str]]:
    stack = env.get("list_stack")
    if stack is None:
        stack = []
        env["list_stack"] = stack
    return stack


def _get_link_stack(env: dict) -> list[bool]:
    stack = env.get("link_stack")
    if stack is None:
        stack = []
        env["link_stack"] = stack
    return stack


def _render_paragraph_open(tokens, idx, options, env) -> str:
    return ""


def _render_paragraph_close(tokens, idx, options, env) -> str:
    return "\n\n"


def _render_heading_open(tokens, idx, options, env) -> str:
    return ""


def _render_heading_close(tokens, idx, options, env) -> str:
    return "\n\n"


def _render_bullet_list_open(tokens, idx, options, env) -> str:
    _get_list_stack(env).append({"type": "bullet"})
    return ""


def _render_bullet_list_close(tokens, idx, options, env) -> str:
    stack = _get_list_stack(env)
    if stack:
        stack.pop()
    return "\n"


def _render_ordered_list_open(tokens, idx, options, env) -> str:
    start_raw = tokens[idx].attrGet("start")
    try:
        start = int(start_raw) if start_raw else 1
    except ValueError:
        start = 1
    _get_list_stack(env).append({"type": "ordered", "index": start})
    return ""


def _render_ordered_list_close(tokens, idx, options, env) -> str:
    stack = _get_list_stack(env)
    if stack:
        stack.pop()
    return "\n"


def _render_list_item_open(tokens, idx, options, env) -> str:
    stack = _get_list_stack(env)
    if stack and stack[-1].get("type") == "ordered":
        index = int(stack[-1].get("index", 1))
        stack[-1]["index"] = index + 1
        return f"{index}. "
    return "• "


def _render_list_item_close(tokens, idx, options, env) -> str:
    return "\n"


def _render_blockquote_open(tokens, idx, options, env) -> str:
    return ""


def _render_blockquote_close(tokens, idx, options, env) -> str:
    return "\n"


def _render_hr(tokens, idx, options, env) -> str:
    return "\n"


def _render_softbreak(tokens, idx, options, env) -> str:
    return "\n"


def _render_hardbreak(tokens, idx, options, env) -> str:
    return "\n"


def _render_strong_open(tokens, idx, options, env) -> str:
    return "<b>"


def _render_strong_close(tokens, idx, options, env) -> str:
    return "</b>"


def _render_em_open(tokens, idx, options, env) -> str:
    return "<i>"


def _render_em_close(tokens, idx, options, env) -> str:
    return "</i>"


def _render_s_open(tokens, idx, options, env) -> str:
    return "<s>"


def _render_s_close(tokens, idx, options, env) -> str:
    return "</s>"


def _render_code_inline(tokens, idx, options, env) -> str:
    return f"<code>{html.escape(tokens[idx].content)}</code>"


def _render_fence(tokens, idx, options, env) -> str:
    return f"<pre><code>{html.escape(tokens[idx].content)}</code></pre>"


def _render_link_open(tokens, idx, options, env) -> str:
    href = tokens[idx].attrGet("href") or ""
    allowed = href.startswith(_ALLOWED_LINK_SCHEMES)
    _get_link_stack(env).append(allowed)
    if not allowed:
        return ""
    return f"<a href=\"{html.escape(href)}\">"


def _render_link_close(tokens, idx, options, env) -> str:
    stack = _get_link_stack(env)
    allowed = stack.pop() if stack else False
    return "</a>" if allowed else ""


def _render_image(tokens, idx, options, env) -> str:
    alt_text = tokens[idx].content or ""
    return html.escape(alt_text)


def _build_markdown() -> MarkdownIt:
    md = MarkdownIt("commonmark", {"html": False, "linkify": False, "breaks": False})
    md.enable("strikethrough")

    md.renderer.rules["paragraph_open"] = _render_paragraph_open
    md.renderer.rules["paragraph_close"] = _render_paragraph_close
    md.renderer.rules["heading_open"] = _render_heading_open
    md.renderer.rules["heading_close"] = _render_heading_close
    md.renderer.rules["bullet_list_open"] = _render_bullet_list_open
    md.renderer.rules["bullet_list_close"] = _render_bullet_list_close
    md.renderer.rules["ordered_list_open"] = _render_ordered_list_open
    md.renderer.rules["ordered_list_close"] = _render_ordered_list_close
    md.renderer.rules["list_item_open"] = _render_list_item_open
    md.renderer.rules["list_item_close"] = _render_list_item_close
    md.renderer.rules["blockquote_open"] = _render_blockquote_open
    md.renderer.rules["blockquote_close"] = _render_blockquote_close
    md.renderer.rules["hr"] = _render_hr
    md.renderer.rules["softbreak"] = _render_softbreak
    md.renderer.rules["hardbreak"] = _render_hardbreak
    md.renderer.rules["strong_open"] = _render_strong_open
    md.renderer.rules["strong_close"] = _render_strong_close
    md.renderer.rules["em_open"] = _render_em_open
    md.renderer.rules["em_close"] = _render_em_close
    md.renderer.rules["s_open"] = _render_s_open
    md.renderer.rules["s_close"] = _render_s_close
    md.renderer.rules["code_inline"] = _render_code_inline
    md.renderer.rules["fence"] = _render_fence
    md.renderer.rules["link_open"] = _render_link_open
    md.renderer.rules["link_close"] = _render_link_close
    md.renderer.rules["image"] = _render_image

    return md


_MD = _build_markdown()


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
