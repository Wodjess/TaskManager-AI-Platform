from __future__ import annotations

import asyncio
import json
import uuid
from datetime import datetime, timedelta, timezone
from typing import AsyncGenerator

import httpx
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, status
from fastapi.responses import StreamingResponse
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.core.deps import get_db
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.file_finder_job import FileFinderJob
from app.db.models.profile import Profile
from app.db.models.task import Task
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.db.session import SessionLocal
from app.schemas.edge_file_finder import (
    EdgeCheckFileFinderRequest,
    EdgeCheckFileFinderResponse,
    EdgeStartFileFinderRequest,
    EdgeStartFileFinderResponse,
    EdgeStreamFileFinderRequest,
    FileFinderResult,
    ToolLogEntry,
)
from app.services.ai_client import AIClient
from app.services.git_providers import GitProviderService

router = APIRouter(prefix="/edge", tags=["edge-file-finder"])

ACTION_KEY = "file_finder"
MAX_TOOL_ITERATIONS = 50
CONFIDENCE_THRESHOLD = 75

# === TOOLS ===

LIST_REPOS_TOOL = {
    "type": "function",
    "function": {
        "name": "list_repos",
        "description": "Получить список всех доступных репозиториев для workspace",
        "parameters": {"type": "object", "properties": {}, "required": []},
    },
}

SEARCH_CODE_TOOL = {
    "type": "function",
    "function": {
        "name": "search_code",
        "description": "Поиск по коду в репозитории",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Поисковый запрос"},
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                "branch": {"type": "string", "default": "main"},
            },
            "required": ["query", "repo"],
        },
    },
}

GET_FILE_CONTENT_TOOL = {
    "type": "function",
    "function": {
        "name": "get_file_content",
        "description": "Получить содержимое файла и информацию об авторах",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                "file_path": {"type": "string"},
                "branch": {"type": "string", "default": "main"},
            },
            "required": ["repo", "file_path"],
        },
    },
}

LIST_REPO_FILES_TOOL = {
    "type": "function",
    "function": {
        "name": "list_repo_files",
        "description": "Получить структуру файлов репозитория",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                "branch": {"type": "string", "default": "main"},
                "path": {"type": "string", "default": "", "description": "Путь к директории"},
            },
            "required": ["repo"],
        },
    },
}

GET_EMPLOYEE_COMMITS_TOOL = {
    "type": "function",
    "function": {
        "name": "get_employee_commits",
        "description": "Получить коммиты сотрудника по всем репозиториям. Используй чтобы понять какие файлы изменял исполнитель.",
        "parameters": {
            "type": "object",
            "properties": {
                "git_username": {"type": "string", "description": "Git username сотрудника"},
                "days": {"type": "integer", "default": 60, "description": "За сколько дней искать коммиты"},
            },
            "required": ["git_username"],
        },
    },
}

GET_FILE_BLAME_TOOL = {
    "type": "function",
    "function": {
        "name": "get_file_blame",
        "description": "Проверить авторов файла (кто вносил изменения). Используй чтобы убедиться что исполнитель работал с файлом.",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                "file_path": {"type": "string"},
                "branch": {"type": "string", "default": "main"},
            },
            "required": ["repo", "file_path"],
        },
    },
}

VERIFY_COMPLETION_TOOL = {
    "type": "function",
    "function": {
        "name": "verify_completion",
        "description": "ФИНАЛЬНЫЙ ШАГ: Вызови когда нашёл файлы, которые реализуют ТЗ. Передай пути файлов и объяснение.",
        "parameters": {
            "type": "object",
            "properties": {
                "files_found": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Пути к найденным файлам",
                },
                "reasoning": {
                    "type": "string",
                    "description": "Объяснение как файлы соответствуют ТЗ",
                },
                "confidence": {
                    "type": "integer",
                    "minimum": 0,
                    "maximum": 100,
                    "description": "Уверенность в соответствии (0-100). Должен быть > 75 для успеха.",
                },
            },
            "required": ["files_found", "reasoning", "confidence"],
        },
    },
}

ALL_TOOLS = [
    LIST_REPOS_TOOL,
    SEARCH_CODE_TOOL,
    GET_FILE_CONTENT_TOOL,
    LIST_REPO_FILES_TOOL,
    GET_EMPLOYEE_COMMITS_TOOL,
    GET_FILE_BLAME_TOOL,
    VERIFY_COMPLETION_TOOL,
]


def _build_system_prompt(assignee_username: str) -> str:
    return f"""Ты - AI агент для проверки задачи. Тебе нужно выяснить сделал ли исполнитель задачу в соответствии с ТЗ, для этого ты можешь искать файлы и проверять в них код. 

ТВОЯ ЗАДАЧА:
1. Изучи описание задачи
2. Найди файлы/код, которые реализуют требования задачи
3. Убедись что код принадлежит исполнителю (проверь через get_employee_commits или get_file_blame)
4. Когда уверен, что исполнитель выполнил задачу в соответствии с ТЗ - вызови verify_completion, не забудь указать полный перечень файлов, которые ты искал.

ОГРАНИЧЕНИЯ:
- Ищи только код, написанный исполнителем: {assignee_username}
- Файл принадлежит исполнителю, если он делал хотя бы один коммит в этот файл
- Используй get_employee_commits чтобы узнать какие файлы изменял исполнитель
- Используй get_file_blame чтобы проверить авторство конкретного файла
- Confidence должен быть > 75% для успешного закрытия

ПОСЛЕДОВАТЕЛЬНОСТЬ ДЕЙСТВИЙ:
1. list_repos - получить список репозиториев
2. get_employee_commits - узнать где работал исполнитель
3. search_code / list_repo_files - найти файлы по ключевым словам из ТЗ
4. get_file_content - изучить содержимое потенциальных файлов
5. get_file_blame - подтвердить авторство файла
6. verify_completion - завершить поиск когда найдены соответствующие файлы с кодом, которые соответствуют ТЗ

ИНСТРУМЕНТЫ:
- list_repos: Список доступных репозиториев
- search_code: Поиск по коду
- get_file_content: Содержимое файла с авторами
- list_repo_files: Структура репозитория
- get_employee_commits: Коммиты сотрудника (понять где он работал)
- get_file_blame: Авторы файла (проверить владение)
- verify_completion: ФИНАЛЬНЫЙ ШАГ когда нашёл файлы

ВАЖНО:
- Если не можешь найти файлы или не уверен - вызови verify_completion с confidence < 75
- Не выдумывай файлы - используй только реально найденные
"""


async def _get_user_and_payload(
    db: AsyncSession, token: str
) -> tuple[AuthCredentials, dict]:
    try:
        payload = decode_token(token)
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token"
        ) from exc
    if payload.get("type") != "access":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token type"
        )
    user_id = payload.get("sub")
    if not user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token subject"
        )
    user = await db.get(AuthCredentials, user_id)
    if not user or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="User inactive"
        )
    return user, payload


async def _resolve_workspace_id(
    db: AsyncSession, request: Request, workspace_id: str | None
) -> tuple[AuthCredentials, str]:
    auth_header = request.headers.get("Authorization") or ""
    if not auth_header.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized"
        )
    token = auth_header.removeprefix("Bearer ").strip()
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized"
        )
    user, payload = await _get_user_and_payload(db, token)
    token_workspace_id = payload.get("workspace_id")
    if token_workspace_id and workspace_id and token_workspace_id != workspace_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Workspace mismatch",
        )
    resolved_workspace_id = token_workspace_id or workspace_id
    if not resolved_workspace_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Workspace ID is required",
        )
    workspace = await db.get(Workspace, resolved_workspace_id)
    if not workspace:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found"
        )
    if not user.is_super_admin:
        membership = await WorkspaceMember.fetch_member(
            db, user.id, str(resolved_workspace_id)
        )
        if not membership:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="User is not part of the workspace",
            )
    return user, str(resolved_workspace_id)


# === Tool Executors ===

async def _execute_list_repos(db: AsyncSession, workspace_id: str) -> str:
    git_service = GitProviderService(db)
    try:
        provider, repos = await git_service.list_repos_edge(workspace_id)
        if not repos:
            return "Репозитории не найдены."
        result = f"Доступные репозитории ({provider}):\n"
        for repo in repos:
            result += f"• {repo['full_name']} (ветка: {repo.get('default_branch', 'main')})\n"
        return result
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


async def _execute_search_code(
    db: AsyncSession, workspace_id: str, query: str, repo: str, branch: str
) -> str:
    git_service = GitProviderService(db)
    try:
        results = await git_service.search_code(workspace_id, repo, query, branch)
        if not results:
            return f"Код по запросу '{query}' не найден в {repo}."
        result_text = f"Результаты поиска '{query}':\n\n"
        for item in results[:10]:
            result_text += f"📄 {item['file_path']}\n"
            if item.get("author"):
                result_text += f"   Автор: {item['author']}\n"
            if item.get("snippet"):
                snippet = item["snippet"][:300] + "..." if len(item["snippet"]) > 300 else item["snippet"]
                result_text += f"   Сниппет: {snippet}\n"
            result_text += "\n"
        return result_text
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


async def _execute_get_file_content(
    db: AsyncSession, workspace_id: str, repo: str, file_path: str, branch: str
) -> str:
    git_service = GitProviderService(db)
    try:
        content = await git_service.get_file_content(workspace_id, repo, file_path, branch)
        if content is None:
            return f"Файл {file_path} не найден."
        contributors = await git_service.get_file_contributors(workspace_id, repo, file_path, branch)
        result_text = f"📄 Файл: {file_path}\n\n"
        if contributors:
            result_text += "Авторы (кто изменял файл):\n"
            for contrib in contributors[:5]:
                result_text += f"  • {contrib['author']} ({contrib['date']})\n"
            result_text += "\n"
        if len(content) > 5000:
            content = content[:5000] + "\n... [файл обрезан]"
        result_text += f"Содержимое:\n```\n{content}\n```"
        return result_text
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


async def _execute_list_repo_files(
    db: AsyncSession, workspace_id: str, repo: str, branch: str, path: str
) -> str:
    git_service = GitProviderService(db)
    try:
        _, tree = await git_service.get_repo_tree(workspace_id, repo, branch, path)
        if not tree:
            return f"Файлы в {repo}/{path} не найдены."
        result_text = f"Структура {repo}/{path or '(root)'}:\n\n"
        for item in tree[:50]:
            icon = "📁" if item.get("type") == "tree" else "📄"
            result_text += f"{icon} {item.get('path', item.get('name', ''))}\n"
        if len(tree) > 50:
            result_text += f"\n... и ещё {len(tree) - 50} файлов"
        return result_text
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


async def _execute_get_employee_commits(
    db: AsyncSession, workspace_id: str, git_username: str, days: int = 60
) -> str:
    if not git_username:
        return "Ошибка: git_username обязателен."
    git_service = GitProviderService(db)
    try:
        provider, repos = await git_service.list_repos_edge(workspace_id)
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"

    if not repos:
        return "Репозитории не найдены."

    since = datetime.utcnow() - timedelta(days=days)
    results = []
    git_username_lower = git_username.lower().lstrip("@")

    for repo in repos[:10]:
        try:
            _, commits = await git_service.list_commits_since_edge(
                workspace_id,
                repo["full_name"],
                repo.get("default_branch", "main"),
                since.isoformat() + "Z",
            )
            user_commits = [
                c for c in commits
                if git_username_lower in c.get("author", "").lower()
                or git_username_lower in c.get("committer", "").lower()
            ]
            if user_commits:
                results.append({"repo": repo["full_name"], "commits": user_commits[:5]})
        except HTTPException:
            continue

    if not results:
        return f"Коммиты от {git_username} за последние {days} дней не найдены."

    text = f"Коммиты от {git_username} за последние {days} дней:\n\n"
    for item in results:
        text += f"📁 {item['repo']}:\n"
        for commit in item["commits"]:
            commit_date = commit.get("date", "")[:10] if commit.get("date") else ""
            commit_msg = commit.get("message", "")[:80]
            files_changed = commit.get("files_changed", [])
            text += f"  • {commit_msg} ({commit_date})\n"
            if files_changed:
                text += f"    Файлы: {', '.join(files_changed[:3])}\n"
        text += "\n"
    return text


async def _execute_get_file_blame(
    db: AsyncSession, workspace_id: str, repo: str, file_path: str, branch: str
) -> str:
    git_service = GitProviderService(db)
    try:
        contributors = await git_service.get_file_contributors(workspace_id, repo, file_path, branch)
        if not contributors:
            return f"Авторы файла {file_path} не найдены."
        result_text = f"Авторы файла {file_path}:\n\n"
        for contrib in contributors[:10]:
            result_text += f"• {contrib['author']} ({contrib['date']}): {contrib['message'][:50]}\n"
        return result_text
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


async def _execute_tool(
    db: AsyncSession, workspace_id: str, tool_name: str, tool_args: dict
) -> str | dict:
    """Execute a tool and return result."""
    if tool_name == "list_repos":
        return await _execute_list_repos(db, workspace_id)
    if tool_name == "search_code":
        return await _execute_search_code(
            db, workspace_id,
            tool_args.get("query", ""),
            tool_args.get("repo", ""),
            tool_args.get("branch", "main"),
        )
    if tool_name == "get_file_content":
        return await _execute_get_file_content(
            db, workspace_id,
            tool_args.get("repo", ""),
            tool_args.get("file_path", ""),
            tool_args.get("branch", "main"),
        )
    if tool_name == "list_repo_files":
        return await _execute_list_repo_files(
            db, workspace_id,
            tool_args.get("repo", ""),
            tool_args.get("branch", "main"),
            tool_args.get("path", ""),
        )
    if tool_name == "get_employee_commits":
        return await _execute_get_employee_commits(
            db, workspace_id,
            tool_args.get("git_username", ""),
            tool_args.get("days", 60),
        )
    if tool_name == "get_file_blame":
        return await _execute_get_file_blame(
            db, workspace_id,
            tool_args.get("repo", ""),
            tool_args.get("file_path", ""),
            tool_args.get("branch", "main"),
        )
    if tool_name == "verify_completion":
        # Return the completion result for processing
        return {
            "type": "completion",
            "files_found": tool_args.get("files_found", []),
            "reasoning": tool_args.get("reasoning", ""),
            "confidence": tool_args.get("confidence", 0),
        }
    return f"Unknown tool: {tool_name}"


async def _run_file_finder_job(
    job_id: uuid.UUID,
    workspace_id: str,
    user_id: uuid.UUID | None = None,
) -> None:
    """Background job to run the file finder agent."""
    async with SessionLocal() as db:
        job = await db.get(FileFinderJob, job_id)
        if not job:
            return

        now = datetime.now(timezone.utc)
        job.status = "processing"
        job.updated_at = now
        job.tool_log = []
        await db.commit()

        try:
            client = AIClient(db)
            workspace_uuid = uuid.UUID(workspace_id)

            model_name, provider, endpoint, headers = await client.get_provider_config(
                ACTION_KEY, workspace_uuid
            )

            system_prompt = _build_system_prompt(job.assignee_git_username)
            messages = [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": f"Найди файлы, реализующие следующую задачу:\n\n{job.task_description}"},
            ]

            print(f"[FILE-FINDER] Starting job {job_id}, model={model_name}, assignee={job.assignee_git_username}", flush=True)

            completion_result = None
            tool_log: list[dict] = []
            
            iteration = 0
            tool_iterations = 0  # Only counts non-verify_completion tool calls
            limit_exceeded = False  # Soft limit flag
            
            # Allow extra iterations after limit for soft limit mode
            MAX_LOOP_ITERATIONS = MAX_TOOL_ITERATIONS + 50

            while iteration < MAX_LOOP_ITERATIONS:
                iteration += 1
                print(f"[FILE-FINDER] Iteration {iteration}, tool_calls={tool_iterations}/{MAX_TOOL_ITERATIONS}", flush=True)
                
                # Check and set limit_exceeded flag
                if tool_iterations >= MAX_TOOL_ITERATIONS and not limit_exceeded:
                    limit_exceeded = True
                    print(f"[FILE-FINDER] Tool limit exceeded, switching to soft limit mode", flush=True)
                    messages.append({
                        "role": "user",
                        "content": "ВНИМАНИЕ: Лимит использования инструментов превышен. Теперь доступен только инструмент verify_completion. Пожалуйста, вызови verify_completion с текущими результатами поиска."
                    })

                payload = client.build_tools_payload(
                    model_name=model_name,
                    provider=provider,
                    messages=messages,
                    tools=ALL_TOOLS,
                    max_tokens=4096,
                    stream=False,
                )
                payload["temperature"] = 0

                timeout = httpx.Timeout(300.0)
                async with httpx.AsyncClient(timeout=timeout) as http_client:
                    http_response = await http_client.post(endpoint, json=payload, headers=headers)

                    if http_response.status_code == 429:
                        job.status = "failed"
                        job.error_message = "Мы превысили rate limit, попробуй обычным способом"
                        job.completed_at = datetime.now(timezone.utc)
                        await db.commit()
                        print(f"[FILE-FINDER] Rate limit exceeded", flush=True)
                        return

                    if http_response.status_code >= 400:
                        raise HTTPException(
                            status_code=status.HTTP_502_BAD_GATEWAY,
                            detail=f"LLM provider error: {http_response.text[:500]}",
                        )

                    response = http_response.json()

                # Extract tool calls
                tool_calls = []
                assistant_content = ""
                reasoning_content = ""  # For DeepSeek Thinking Mode

                if provider == "openai" or provider == "deepseek":
                    choice = response.get("choices", [{}])[0]
                    message = choice.get("message", {})
                    assistant_content = message.get("content", "") or ""
                    tool_calls = message.get("tool_calls", [])
                    # Extract reasoning_content for DeepSeek Thinking Mode
                    reasoning_content = message.get("reasoning_content", "") or ""
                elif provider == "anthropic":
                    content_blocks = response.get("content", [])
                    for block in content_blocks:
                        if block.get("type") == "text":
                            assistant_content = block.get("text", "")
                        elif block.get("type") == "tool_use":
                            tool_calls.append({
                                "id": block.get("id"),
                                "function": {
                                    "name": block.get("name"),
                                    "arguments": json.dumps(block.get("input", {})),
                                },
                            })
                elif provider == "google":
                    candidates = response.get("candidates", [{}])
                    if candidates:
                        content = candidates[0].get("content", {})
                        parts = content.get("parts", [])
                        for part in parts:
                            if "text" in part:
                                assistant_content = part["text"]
                            elif "functionCall" in part:
                                fc = part["functionCall"]
                                tool_calls.append({
                                    "id": f"call_{iteration}",
                                    "function": {
                                        "name": fc.get("name"),
                                        "arguments": json.dumps(fc.get("args", {})),
                                    },
                                })

                # If no tool calls, add assistant message and finish
                if not tool_calls:
                    assistant_message = {
                        "role": "assistant",
                        "content": assistant_content,
                    }
                    if provider == "deepseek":
                        assistant_message["reasoning_content"] = reasoning_content
                    messages.append(assistant_message)
                    
                    if limit_exceeded:
                        # Agent responded with text after limit - treat as confidence=0
                        print(f"[FILE-FINDER] Agent finished with text response after limit (treating as confidence=0)", flush=True)
                        completion_result = {
                            "files_found": [],
                            "reasoning": assistant_content[:1000] if assistant_content else "Агент не смог определить файлы",
                            "confidence": 0,
                            "type": "completion",
                        }
                    else:
                        print(f"[FILE-FINDER] Agent finished without tool calls", flush=True)
                    break
                
                # If there are tool_calls, DON'T add assistant message here!
                # It will be added via build_tool_result_messages() below

                # Execute tool calls
                for tool_call in tool_calls:
                    func = tool_call.get("function", {})
                    tool_name = func.get("name", "")
                    try:
                        tool_args = json.loads(func.get("arguments", "{}"))
                    except json.JSONDecodeError:
                        tool_args = {}

                    print(f"[FILE-FINDER] Executing tool: {tool_name}", flush=True)

                    # Add to log as "running"
                    tool_log.append({
                        "tool": tool_name,
                        "args": tool_args,
                        "status": "running",
                        "timestamp": datetime.now(timezone.utc).isoformat(),
                    })
                    job.tool_log = tool_log
                    flag_modified(job, "tool_log")
                    job.updated_at = datetime.now(timezone.utc)
                    await db.commit()

                    # Execute tool (with soft limit check)
                    if limit_exceeded and tool_name != "verify_completion":
                        # In soft limit mode, all tools except verify_completion return a message
                        result = "Превышен лимит инструментов. Пора генерировать финальный ответ. Вызови verify_completion с текущими результатами поиска (files_found, reasoning, confidence)."
                        print(f"[FILE-FINDER] Soft limit: blocked {tool_name}", flush=True)
                    else:
                        result = await _execute_tool(db, workspace_id, tool_name, tool_args)

                    # Update log to "completed"
                    tool_log[-1]["status"] = "completed"
                    job.tool_log = tool_log
                    flag_modified(job, "tool_log")
                    job.updated_at = datetime.now(timezone.utc)
                    await db.commit()

                    # Handle verify_completion - does NOT count towards tool_iterations
                    if isinstance(result, dict) and result.get("type") == "completion":
                        completion_result = result
                        print(f"[FILE-FINDER] verify_completion called, confidence={result.get('confidence')}", flush=True)
                        break

                    # Check for rate limit
                    if isinstance(result, str) and "rate_limited" in result:
                        job.status = "failed"
                        job.error_message = "Мы превысили rate limit, попробуй обычным способом"
                        job.completed_at = datetime.now(timezone.utc)
                        job.updated_at = datetime.now(timezone.utc)
                        await db.commit()
                        return

                    # Increment tool_iterations only for non-verify_completion tools
                    tool_iterations += 1

                    # Add tool result to messages using build_tool_result_messages
                    # This correctly adds BOTH assistant message (with tool_calls) AND tool message
                    # Critical for DeepSeek Reasoner which requires proper message format
                    tool_result_messages = client.build_tool_result_messages(
                        provider,
                        tool_call.get("id", f"call_{iteration}"),
                        tool_name,
                        tool_args,
                        result if isinstance(result, str) else json.dumps(result),
                        reasoning_content=reasoning_content if provider == "deepseek" else None,
                    )
                    messages.extend(tool_result_messages)
                    reasoning_content = ""  # Reset after use

                if completion_result:
                    break

            # Process completion result
            now = datetime.now(timezone.utc)

            if completion_result:
                confidence = completion_result.get("confidence", 0)
                files_found = completion_result.get("files_found", [])
                reasoning = completion_result.get("reasoning", "")

                if confidence >= CONFIDENCE_THRESHOLD and files_found:
                    job.status = "completed"
                    job.result = {
                        "files_found": files_found,
                        "reasoning": reasoning,
                        "confidence": confidence,
                        "passed": True,
                    }
                    print(f"[FILE-FINDER] Success! Files: {files_found}", flush=True)
                else:
                    job.status = "completed"
                    job.result = {
                        "files_found": files_found,
                        "reasoning": reasoning,
                        "confidence": confidence,
                        "passed": False,
                    }
                    job.error_message = f"Не удалось найти соответствующие файлы (уверенность: {confidence}%)"
                    print(f"[FILE-FINDER] Failed: confidence={confidence}", flush=True)
            else:
                # No completion_result after loop exhaustion - should not happen with soft limit
                # but handle as a fallback
                print(f"[FILE-FINDER] Loop exhausted without completion result", flush=True)
                job.status = "failed"
                job.error_message = f"Агент не смог завершить поиск (использовано итераций: {iteration})"

            job.completed_at = now
            job.updated_at = now
            await db.commit()

            # Update task.last_ai_verification_at for cooldown (regardless of result)
            if job.task_id:
                task = await db.get(Task, job.task_id)
                if task:
                    task.last_ai_verification_at = now
                    if user_id:
                        task.last_ai_verification_by = user_id
                    
                    # If passed, also update task status
                    if job.result and job.result.get("passed"):
                        task.code_review_passed = True
                        task.status = "completed"
                        task.completed_at = now
                        task.updated_at = now
                        task.ai_reasoning_summary = {
                            "type": "file_finder",
                            "files_found": job.result.get("files_found", []),
                            "reasoning": job.result.get("reasoning", ""),
                            "confidence": job.result.get("confidence", 0),
                        }
                        print(f"[FILE-FINDER] Task {job.task_id} marked as completed", flush=True)
                    
                    await db.commit()
                    print(f"[FILE-FINDER] Updated last_ai_verification_at for task {job.task_id}", flush=True)

        except Exception as exc:
            import traceback
            traceback.print_exc()
            now = datetime.now(timezone.utc)
            job.status = "failed"
            job.error_message = str(exc)
            job.completed_at = now
            job.updated_at = now
            await db.commit()


@router.post(
    "/start-file-finder",
    response_model=EdgeStartFileFinderResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def start_file_finder(
    payload: EdgeStartFileFinderRequest,
    request: Request,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
) -> EdgeStartFileFinderResponse:
    if not payload.task_id or not payload.task_description:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Missing required parameters",
        )

    user, workspace_id = await _resolve_workspace_id(db, request, payload.workspace_id)

    try:
        task_uuid = uuid.UUID(payload.task_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid task ID",
        ) from exc

    task = await db.get(Task, task_uuid)
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
    if task.workspace_id and str(task.workspace_id) != workspace_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Task does not belong to workspace",
        )

    # Check for active file finder jobs for this task (pending or processing)
    active_job_result = await db.execute(
        select(FileFinderJob).where(
            FileFinderJob.task_id == task_uuid,
            or_(
                FileFinderJob.status == "pending",
                FileFinderJob.status == "processing"
            )
        )
    )
    active_job = active_job_result.scalars().first()
    if active_job:
        # Return existing job for resume instead of error
        return EdgeStartFileFinderResponse(
            job_id=str(active_job.id),
            status=active_job.status,
            message="Resuming existing file finder job",
            resumed=True,
        )

    # Check cooldown (30 minutes)
    COOLDOWN_MINUTES = 30
    if task.last_ai_verification_at:
        last_verification = task.last_ai_verification_at
        if last_verification.tzinfo is None:
            last_verification = last_verification.replace(tzinfo=timezone.utc)
        now = datetime.now(timezone.utc)
        diff_minutes = (now - last_verification).total_seconds() / 60
        if diff_minutes < COOLDOWN_MINUTES:
            remaining = int(COOLDOWN_MINUTES - diff_minutes)
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"Please wait {remaining} minutes before starting another verification"
            )

    # Get assignee git username
    if not task.assigned_to:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Task has no assignee",
        )

    profile_result = await db.execute(
        select(Profile).where(Profile.user_id == task.assigned_to)
    )
    assignee_profile = profile_result.scalars().first()
    if not assignee_profile:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Assignee profile not found",
        )

    git_username = assignee_profile.gitlab_username or assignee_profile.username or ""
    if not git_username:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Assignee has no git username configured",
        )

    job = FileFinderJob(
        task_id=task_uuid,
        workspace_id=uuid.UUID(workspace_id),
        assignee_git_username=git_username,
        task_description=payload.task_description,
        status="pending",
    )
    db.add(job)
    await db.commit()
    await db.refresh(job)

    background_tasks.add_task(_run_file_finder_job, job.id, workspace_id, user.id if user else None)

    return EdgeStartFileFinderResponse(
        job_id=str(job.id),
        status="pending",
        message="File finder started in background",
    )


@router.post(
    "/check-file-finder",
    response_model=EdgeCheckFileFinderResponse,
)
async def check_file_finder(
    payload: EdgeCheckFileFinderRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeCheckFileFinderResponse:
    auth_header = request.headers.get("Authorization") or ""
    if not auth_header.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized"
        )
    token = auth_header.removeprefix("Bearer ").strip()
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized"
        )
    user, _ = await _get_user_and_payload(db, token)

    try:
        job_uuid = uuid.UUID(payload.job_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid job ID",
        ) from exc

    job = await db.get(FileFinderJob, job_uuid)
    if not job:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="File finder job not found"
        )

    result = None
    if job.result:
        result = FileFinderResult(
            files_found=job.result.get("files_found", []),
            reasoning=job.result.get("reasoning", ""),
            confidence=job.result.get("confidence", 0),
        )

    tool_log_entries = None
    if job.tool_log:
        tool_log_entries = [
            ToolLogEntry(
                tool=entry.get("tool", ""),
                args=entry.get("args"),
                status=entry.get("status", ""),
                timestamp=entry.get("timestamp", ""),
            )
            for entry in job.tool_log
        ]

    return EdgeCheckFileFinderResponse(
        status=job.status,
        result=result,
        error_message=job.error_message,
        tool_log=tool_log_entries,
    )


# === SSE Streaming Endpoint ===


async def _stream_job_status(
    job_id: uuid.UUID,
) -> AsyncGenerator[str, None]:
    """Stream job status updates via SSE with database polling."""
    last_tool_log_len = 0
    last_status = ""
    max_iterations = 1500  # 25 minutes with 1s interval
    iteration = 0

    while iteration < max_iterations:
        iteration += 1

        async with SessionLocal() as db:
            job = await db.get(FileFinderJob, job_id)

            if not job:
                yield f"data: {json.dumps({'type': 'error', 'message': 'Job not found'})}\n\n"
                return

            # Send status update if changed
            if job.status != last_status:
                last_status = job.status
                yield f"data: {json.dumps({'type': 'status', 'status': job.status})}\n\n"

            # Send new tool_log entries
            if job.tool_log and len(job.tool_log) > last_tool_log_len:
                new_entries = job.tool_log[last_tool_log_len:]
                for entry in new_entries:
                    yield f"data: {json.dumps({'type': 'tool_log', 'entry': entry})}\n\n"
                last_tool_log_len = len(job.tool_log)

            # Check completion
            if job.status == "completed":
                result_data = {
                    "type": "completed",
                    "result": {
                        "filesFound": job.result.get("files_found", []) if job.result else [],
                        "reasoning": job.result.get("reasoning", "") if job.result else "",
                        "confidence": job.result.get("confidence", 0) if job.result else 0,
                    },
                }
                yield f"data: {json.dumps(result_data)}\n\n"
                yield "data: [DONE]\n\n"
                return

            if job.status == "failed":
                yield f"data: {json.dumps({'type': 'failed', 'errorMessage': job.error_message or 'Unknown error'})}\n\n"
                yield "data: [DONE]\n\n"
                return

        # Wait before next check
        await asyncio.sleep(1)

    # Timeout
    yield f"data: {json.dumps({'type': 'timeout', 'message': 'Job monitoring timed out'})}\n\n"
    yield "data: [DONE]\n\n"


@router.post("/stream-file-finder-status")
async def stream_file_finder_status(
    payload: EdgeStreamFileFinderRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    """Stream file finder job status updates via SSE."""
    auth_header = request.headers.get("Authorization") or ""
    if not auth_header.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Unauthorized",
        )
    token = auth_header.removeprefix("Bearer ").strip()
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Unauthorized",
        )

    user, _ = await _get_user_and_payload(db, token)

    try:
        job_uuid = uuid.UUID(payload.job_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid job ID",
        ) from exc

    # Verify job exists
    job = await db.get(FileFinderJob, job_uuid)
    if not job:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="File finder job not found",
        )

    return StreamingResponse(
        _stream_job_status(job_uuid),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
