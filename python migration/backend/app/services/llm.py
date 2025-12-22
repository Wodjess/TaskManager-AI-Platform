from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, Iterable, List, Optional

import httpx

from app.core.config import settings


@dataclass
class TokenUsage:
    prompt_tokens: int
    completion_tokens: int
    total_tokens: int


@dataclass
class VerificationResult:
    passed: bool
    confidence: float
    feedback: str
    issues: List[Dict[str, Any]]
    commitInfo: Dict[str, Any]


async def _request_json_object(
    *,
    provider: str,
    model: str,
    prompt: str,
    max_tokens: int = 8000,
) -> Dict[str, Any]:
    if provider == "deepseek":
        if settings.deepseek_api_key == "changeme":
            raise RuntimeError("DEEPSEEK_API_KEY is not configured")
        payload = {
            "model": model,
            "messages": [
                {"role": "system", "content": "You are a senior code reviewer. Respond only with valid JSON."},
                {"role": "user", "content": prompt},
            ],
            "temperature": 0,
            "max_tokens": max_tokens,
            "response_format": {"type": "json_object"},
        }
        async with httpx.AsyncClient(timeout=60) as client:
            response = await client.post(
                "https://api.deepseek.com/chat/completions",
                headers={"Authorization": f"Bearer {settings.deepseek_api_key}"},
                json=payload,
            )
        response.raise_for_status()
        return response.json()

    if settings.openai_api_key == "changeme":
        raise RuntimeError("OPENAI_API_KEY is not configured")

    if model.startswith("gpt-5"):
        payload = {
            "model": model,
            "max_output_tokens": max_tokens,
            "reasoning": {"effort": "low"},
            "input": prompt,
            "text": {"format": {"type": "json_object"}},
        }
        async with httpx.AsyncClient(timeout=60) as client:
            response = await client.post(
                "https://api.openai.com/v1/responses",
                headers={"Authorization": f"Bearer {settings.openai_api_key}"},
                json=payload,
            )
        response.raise_for_status()
        return response.json()

    payload = {
        "model": model,
        "messages": [
            {"role": "system", "content": "You are a senior code reviewer. Respond only with valid JSON."},
            {"role": "user", "content": prompt},
        ],
        "max_completion_tokens": max_tokens,
        "response_format": {"type": "json_object"},
    }
    async with httpx.AsyncClient(timeout=60) as client:
        response = await client.post(
            "https://api.openai.com/v1/chat/completions",
            headers={"Authorization": f"Bearer {settings.openai_api_key}"},
            json=payload,
        )
    response.raise_for_status()
    return response.json()


async def _request_text(
    *,
    provider: str,
    model: str,
    messages: Iterable[Dict[str, str]],
    max_tokens: int = 500,
) -> str:
    if provider == "deepseek":
        if settings.deepseek_api_key == "changeme":
            raise RuntimeError("DEEPSEEK_API_KEY is not configured")
        async with httpx.AsyncClient(timeout=60) as client:
            response = await client.post(
                "https://api.deepseek.com/chat/completions",
                headers={"Authorization": f"Bearer {settings.deepseek_api_key}"},
                json={
                    "model": model,
                    "messages": list(messages),
                    "max_tokens": max_tokens,
                    "temperature": 0,
                },
            )
        response.raise_for_status()
        data = response.json()
        return data.get("choices", [{}])[0].get("message", {}).get("content", "")

    if settings.openai_api_key == "changeme":
        raise RuntimeError("OPENAI_API_KEY is not configured")

    if "codex" in model:
        async with httpx.AsyncClient(timeout=60) as client:
            response = await client.post(
                "https://api.openai.com/v1/responses",
                headers={"Authorization": f"Bearer {settings.openai_api_key}"},
                json={
                    "model": model,
                    "input": list(messages),
                    "max_output_tokens": max_tokens,
                    "reasoning": {"effort": "low"},
                },
            )
        response.raise_for_status()
        data = response.json()
        output = next((item for item in data.get("output", []) if item.get("type") == "message"), {})
        return (output.get("content") or [{}])[0].get("text", "")

    async with httpx.AsyncClient(timeout=60) as client:
        response = await client.post(
            "https://api.openai.com/v1/chat/completions",
            headers={"Authorization": f"Bearer {settings.openai_api_key}"},
            json={
                "model": model,
                "messages": list(messages),
                "max_completion_tokens": max_tokens,
            },
        )
    response.raise_for_status()
    data = response.json()
    return data.get("choices", [{}])[0].get("message", {}).get("content", "")


def _safe_model() -> tuple[str, str]:
    return settings.llm_provider, settings.llm_model


async def answer_commits_chat(question: str, commits: List[dict], chat_history: Optional[List[dict]] = None) -> str:
    provider, model = _safe_model()
    history = chat_history or []
    commits_summary = "\n".join(
        f"- {commit.get('message', '')} ({commit.get('sha', '')})" for commit in commits[:20]
    )
    messages = [
        {"role": "system", "content": "You are a helpful assistant answering questions about git commits."},
        {"role": "user", "content": f"Commits:\n{commits_summary}\n\nQuestion: {question}"},
    ]
    for entry in history[-6:]:
        role = entry.get("role", "user")
        content = entry.get("content", "")
        messages.append({"role": role, "content": content})
    try:
        return await _request_text(provider=provider, model=model, messages=messages)
    except RuntimeError:
        return "AI is not configured. Please set OPENAI_API_KEY or DEEPSEEK_API_KEY."


async def answer_documentation_chat(question: str, chat_history: Optional[List[dict]] = None) -> str:
    provider, model = _safe_model()
    messages = [
        {"role": "system", "content": "You answer questions about project documentation succinctly."},
        {"role": "user", "content": question},
    ]
    for entry in (chat_history or [])[-6:]:
        messages.append({"role": entry.get("role", "user"), "content": entry.get("content", "")})
    try:
        return await _request_text(provider=provider, model=model, messages=messages)
    except RuntimeError:
        return "AI is not configured. Please set OPENAI_API_KEY or DEEPSEEK_API_KEY."


async def continue_verification_chat(messages: List[dict]) -> str:
    provider, model = _safe_model()
    formatted = [{"role": m.get("role", "user"), "content": m.get("content", "")} for m in messages]
    try:
        return await _request_text(provider=provider, model=model, messages=formatted)
    except RuntimeError:
        return "AI is not configured. Please set OPENAI_API_KEY or DEEPSEEK_API_KEY."


async def answer_tasks_knowledge(question: str, chat_history: Optional[List[dict]] = None) -> str:
    provider, model = _safe_model()
    messages = [
        {"role": "system", "content": "You answer questions about task history and knowledge base."},
        {"role": "user", "content": question},
    ]
    for entry in (chat_history or [])[-6:]:
        messages.append({"role": entry.get("role", "user"), "content": entry.get("content", "")})
    try:
        return await _request_text(provider=provider, model=model, messages=messages)
    except RuntimeError:
        return "AI is not configured. Please set OPENAI_API_KEY or DEEPSEEK_API_KEY."


async def estimate_task_hours(title: str, description: Optional[str] = None) -> float:
    provider, model = _safe_model()
    prompt = f"Estimate hours to complete task.\nTitle: {title}\nDescription: {description or ''}"
    try:
        response = await _request_json_object(provider=provider, model=model, prompt=prompt, max_tokens=500)
        result = response.get("data") or response
        hours = float(result.get("hours", 1.0))
        return max(hours, 0.1)
    except Exception:
        return 1.0


async def estimate_commit_hours(commits: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    provider, model = _safe_model()
    prompt = f"Estimate hours for commits. Respond JSON with list of objects: sha, hours.\nCommits: {commits}"
    try:
        response = await _request_json_object(provider=provider, model=model, prompt=prompt, max_tokens=1000)
        result = response.get("data") or response
        if isinstance(result, list):
            return result
    except Exception:
        pass
    return [{"sha": commit.get("sha", ""), "hours": 1.0} for commit in commits]


async def verify_code(task_description: str, commit_info: Dict[str, Any], files: List[Dict[str, Any]]) -> VerificationResult:
    provider, model = _safe_model()
    files_context = "\n".join(
        f"File: {f.get('filename')} ({f.get('status')})\n{f.get('content', '')}" for f in files[:10]
    )
    prompt = f"""You are a senior code reviewer. Respond with JSON:
{{"passed": bool, "confidence": number, "feedback": string, "issues": []}}

Task: {task_description}
Commit: {commit_info}
Files:
{files_context}
"""
    try:
        response = await _request_json_object(provider=provider, model=model, prompt=prompt, max_tokens=1500)
        result = response.get("data") or response
        return VerificationResult(
            passed=bool(result.get("passed", False)),
            confidence=float(result.get("confidence", 0.0)),
            feedback=str(result.get("feedback", "")),
            issues=result.get("issues") or [],
            commitInfo=commit_info,
        )
    except Exception:
        return VerificationResult(
            passed=False,
            confidence=0.0,
            feedback="AI is not configured. Please set OPENAI_API_KEY or DEEPSEEK_API_KEY.",
            issues=[],
            commitInfo=commit_info,
        )
