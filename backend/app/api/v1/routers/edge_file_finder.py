from __future__ import annotations

import asyncio
import fnmatch
import hashlib
import io
import json
import os
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import quote

import httpx
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, status
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified

from app.core.deps import get_db
from app.core.security import decode_token
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.file_finder_context_artifact import FileFinderContextArtifact
from app.db.models.file_finder_job import FileFinderJob
from app.db.models.profile import Profile
from app.db.models.task import Task
from app.db.models.workspace import Workspace
from app.db.models.workspace_member import WorkspaceMember
from app.db.session import SessionLocal
from app.schemas.edge_file_finder import (
    EdgeCheckActiveFileFinderRequest,
    EdgeCheckActiveFileFinderResponse,
    EdgeCheckFileFinderRequest,
    EdgeCheckFileFinderResponse,
    EdgeStartFileFinderRequest,
    EdgeStartFileFinderResponse,
    FileFinderResult,
    ToolLogEntry,
)
from app.services.ai_client import AIClient
from app.services.git_providers import GitProviderService

router = APIRouter(prefix="/edge", tags=["edge-file-finder"])

ACTION_KEY = "file_finder"
MAX_TOOL_ITERATIONS = 60
MAX_PHASE2_TOOL_ITERATIONS = 120
MAX_TOOL_LOG_SIZE = 100
CONFIDENCE_THRESHOLD = 75
LLM_MAX_REQUEST_ATTEMPTS = 3
MAX_FILE_LINES_PER_TOOL = 400
DEFAULT_SEARCH_MAX_HITS = 20
TOOL_RESULT_INLINE_CHAR_LIMIT = 1800
TOOL_RESULT_SUMMARY_CHAR_LIMIT = 700
MESSAGE_BUDGET_EST_TOKENS = 105000
MESSAGE_BUDGET_RESERVE_TOKENS = 30000
CONTEXT_BUDGET_COMPRESSION_RATIO = 10
CONTEXT_BUDGET_SUMMARY_INPUT_CHAR_LIMIT = 112000
CONTEXT_BUDGET_SUMMARY_MAX_TOKENS = 8000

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
        "description": "Поиск по коду в репозитории с поддержкой фильтрации по языку и пагинации",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Поисковый запрос"},
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                "branch": {"type": "string", "default": "main"},
                "language": {
                    "type": "string",
                    "description": "Фильтр по языку программирования (python, typescript, javascript, go, java, rust, cpp, csharp, ruby, php, sql, html, css, yaml, json, shell)"
                },
                "page": {"type": "integer", "default": 1, "description": "Страница результатов (для пагинации)"},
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

GET_FILE_CONTENT_FULL_TOOL = {
    "type": "function",
    "function": {
        "name": "get_file_content_full",
        "description": "Получить полное содержимое файла и информацию об авторах (без обрезки)",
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

GET_FILE_LINES_TOOL = {
    "type": "function",
    "function": {
        "name": "get_file_lines",
        "description": "Получить диапазон строк из файла (построчное чтение)",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                "file_path": {"type": "string", "description": "Путь к файлу"},
                "branch": {"type": "string", "default": "main"},
                "start_line": {"type": "integer", "description": "Начальная строка (1-based)"},
                "end_line": {"type": "integer", "description": "Конечная строка (1-based, включительно)"},
                "max_lines": {"type": "integer", "description": "Максимум строк за один вызов (1-400)"},
            },
            "required": ["repo", "file_path"],
        },
    },
}

SEARCH_IN_FILES_TOOL = {
    "type": "function",
    "function": {
        "name": "search_in_files",
        "description": "Поиск внутри списка файлов (только переданные в фазе 2)",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                "file_paths": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Список путей файлов для поиска",
                },
                "query": {"type": "string", "description": "Строка поиска"},
                "branch": {"type": "string", "default": "main"},
                "case_sensitive": {"type": "boolean", "default": False},
                "max_hits": {"type": "integer", "description": "Максимальное число совпадений (1-50)"},
            },
            "required": ["repo", "file_paths", "query"],
        },
    },
}

APPEND_EVIDENCE_TOOL = {
    "type": "function",
    "function": {
        "name": "append_evidence",
        "description": "Сохранить доказательство в журнал фазы 2",
        "parameters": {
            "type": "object",
            "properties": {
                "criterion_id": {"type": "string", "description": "ID критерия (например C1)"},
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                "commit_sha": {"type": "string", "description": "SHA коммита (если относится к коммиту)"},
                "file_path": {"type": "string", "description": "Путь к файлу"},
                "branch": {"type": "string", "default": "main"},
                "start_line": {"type": "integer", "description": "Начальная строка (1-based)"},
                "end_line": {"type": "integer", "description": "Конечная строка (1-based, включительно)"},
                "summary": {"type": "string", "description": "Краткое описание доказательства"},
                "snippet": {"type": "string", "description": "Короткий фрагмент кода (опционально)"},
            },
            "required": ["criterion_id", "repo", "file_path", "summary"],
        },
    },
}

SET_CRITERION_STATUS_TOOL = {
    "type": "function",
    "function": {
        "name": "set_criterion_status",
        "description": "Сохранить статус критерия в фазе 2",
        "parameters": {
            "type": "object",
            "properties": {
                "id": {"type": "string", "description": "ID критерия (например C1)"},
                "status": {
                    "type": "string",
                    "enum": ["pass", "fail", "partial", "unknown"],
                    "description": "Статус критерия",
                },
                "confidence": {"type": "integer", "minimum": 0, "maximum": 100},
                "evidence_ids": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Список evidence_id, подтверждающих критерий",
                },
            },
            "required": ["id", "status"],
        },
    },
}

GET_COMMIT_FILES_FULL_TOOL = {
    "type": "function",
    "function": {
        "name": "get_commit_files_full",
        "description": "Получить полные изменения коммита (diff и/или полный контент файлов)",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                "commit_sha": {"type": "string", "description": "SHA коммита"},
                "branch": {"type": "string", "default": "main"},
            },
            "required": ["repo", "commit_sha"],
        },
    },
}

REQUEST_PHASE1_RETRY_TOOL = {
    "type": "function",
    "function": {
        "name": "request_phase1_retry",
        "description": "Запросить повторный запуск фазы 1, если не хватает файлов для уверенной проверки",
        "parameters": {
            "type": "object",
            "properties": {
                "reasoning": {
                    "type": "string",
                    "description": "Полное объяснение, почему не хватает файлов или проверок",
                },
                "missing_context": {
                    "type": "string",
                    "description": "Кратко: чего не хватает (например: не нашли X / нет проверки Y / нужно посмотреть Z)",
                },
                "files_checked": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Список файлов, которые уже проверены (пути, без содержимого)",
                },
                "commits_checked": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Список коммитов, которые уже проверены (repo|sha|branch)",
                },
            },
            "required": ["reasoning", "missing_context"],
        },
    },
}

LIST_REPO_FILES_TOOL = {
    "type": "function",
    "function": {
        "name": "list_repo_files",
        "description": "Получить структуру файлов репозитория с опциональным рекурсивным обходом",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                "branch": {"type": "string", "default": "main"},
                "path": {"type": "string", "default": "", "description": "Путь к директории"},
                "recursive": {"type": "boolean", "default": False, "description": "Рекурсивный обход всех поддиректорий"},
                "max_depth": {"type": "integer", "default": 3, "description": "Максимальная глубина рекурсии (1-5)"},
                "extensions": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Фильтр по расширениям файлов (например: ['.py', '.ts'])"
                },
                "cursor": {
                    "type": "integer",
                    "default": 0,
                    "description": "Смещение для постраничного обхода (0-based)",
                },
                "limit": {
                    "type": "integer",
                    "default": 100,
                    "description": "Размер страницы (1-300)",
                },
            },
            "required": ["repo"],
        },
    },
}

SEARCH_FILES_BY_NAME_TOOL = {
    "type": "function",
    "function": {
        "name": "search_files_by_name",
        "description": "Поиск файлов по имени или glob-паттерну (например: '*.test.ts', 'auth*.py')",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                "pattern": {"type": "string", "description": "Glob-паттерн для поиска (например: '*.py', 'auth*', '*.test.ts')"},
                "branch": {"type": "string", "default": "main"},
            },
            "required": ["repo", "pattern"],
        },
    },
}

LIST_BRANCHES_TOOL = {
    "type": "function",
    "function": {
        "name": "list_branches",
        "description": "Получить список веток репозитория",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
            },
            "required": ["repo"],
        },
    },
}

GET_EMPLOYEE_COMMITS_TOOL = {
    "type": "function",
    "function": {
        "name": "get_employee_commits",
        "description": "Получить коммиты сотрудника по всем веткам (до 15 на репозиторий) с измененными файлами.",
        "parameters": {
            "type": "object",
            "properties": {
                "git_username": {"type": "string", "description": "Email сотрудника (поле git_username)"},
                "days": {"type": "integer", "default": 7, "description": "За сколько дней искать коммиты"},
                "repo": {
                    "type": "string",
                    "description": "Опционально: полное имя репозитория (owner/repo или group/project). Если не указано — поиск по всем репозиториям."
                },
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

GET_COMMIT_DETAILS_TOOL = {
    "type": "function",
    "function": {
        "name": "get_commit_details",
        "description": "Получить детали коммита: автор, сообщение, изменённые файлы, статистика добавлений/удалений",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                "commit_sha": {"type": "string", "description": "SHA коммита (полный или короткий)"},
            },
            "required": ["repo", "commit_sha"],
        },
    },
}

GET_FILE_HISTORY_TOOL = {
    "type": "function",
    "function": {
        "name": "get_file_history",
        "description": "Получить историю изменений файла - кто и когда вносил изменения",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                "file_path": {"type": "string", "description": "Путь к файлу"},
                "branch": {"type": "string", "default": "main"},
                "limit": {"type": "integer", "default": 10, "description": "Количество записей истории"},
            },
            "required": ["repo", "file_path"],
        },
    },
}

OPEN_OFFICE_TOOL = {
    "type": "function",
    "function": {
        "name": "open_office",
        "description": "Открыть и прочитать содержимое офисных документов (PDF, Word, Excel). Извлекает текст из бинарных файлов.",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {
                    "type": "string",
                    "description": "Полное имя репозитория (owner/repo)"
                },
                "file_path": {
                    "type": "string",
                    "description": "Путь к файлу (например: docs/report.pdf, specs/requirements.docx)"
                },
                "branch": {
                    "type": "string",
                    "default": "main",
                    "description": "Ветка репозитория"
                },
            },
            "required": ["repo", "file_path"],
        },
    },
}

VERIFY_COMPLETION_TOOL = {
    "type": "function",
    "function": {
        "name": "verify_completion",
        "description": "ФИНАЛЬНЫЙ ШАГ: Вызови когда проверил файлы на соответствие ТЗ. Передай результаты по критериям и доказательства (если они уже сохранены через append_evidence/set_criterion_status — можно передать пустые массивы).",
        "parameters": {
            "type": "object",
            "properties": {
                "files_found": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Пути к проверенным файлам",
                },
                "commits_checked": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                            "commit_sha": {"type": "string", "description": "SHA коммита"},
                            "branch": {"type": "string", "default": "main"},
                        },
                        "required": ["repo", "commit_sha"],
                    },
                    "description": "Коммиты, по которым выполнялась проверка",
                },
                "criteria_results": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": {"type": "string", "description": "Идентификатор критерия"},
                            "requirement": {
                                "type": "string",
                                "enum": ["must", "optional"],
                                "description": "Тип критерия: must или optional",
                            },
                            "text": {"type": "string", "description": "Формулировка критерия"},
                            "status": {
                                "type": "string",
                                "enum": ["pass", "fail", "partial", "unknown"],
                                "description": "Статус выполнения критерия",
                            },
                        },
                        "required": ["id", "requirement", "text", "status"],
                    },
                    "description": "Результаты проверки по каждому критерию ТЗ (можно пустой массив, если статусы уже сохранены)",
                },
                "evidence": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "criterion_id": {
                                "type": "string",
                                "description": "ID критерия, к которому относится доказательство",
                            },
                            "repo": {
                                "type": "string",
                                "description": "Полное имя репозитория (owner/repo)",
                            },
                            "commit_sha": {
                                "type": "string",
                                "description": "SHA коммита (если evidence относится к конкретному коммиту)",
                            },
                            "file_path": {
                                "type": "string",
                                "description": "Файл, где найдено соответствие",
                            },
                            "branch": {
                                "type": "string",
                                "description": "Ветка репозитория (по умолчанию main)",
                            },
                            "start_line": {
                                "type": "integer",
                                "description": "Начальная строка (1-based)",
                            },
                            "end_line": {
                                "type": "integer",
                                "description": "Конечная строка (1-based, включительно)",
                            },
                            "snippet": {
                                "type": "string",
                                "description": "Короткий фрагмент кода (если нет line range)",
                            },
                            "location": {
                                "type": "string",
                                "description": "Функция/класс/блок/примерный диапазон строк",
                            },
                            "summary": {
                                "type": "string",
                                "description": "Краткое описание/пересказ доказательства (без длинных цитат)",
                            },
                        },
                        "required": ["criterion_id", "repo", "file_path", "summary"],
                    },
                    "description": "Доказательства соответствия критериям (можно пустой массив, если доказательства уже сохранены)",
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
            "required": ["files_found", "criteria_results", "evidence", "reasoning", "confidence"],
        },
    },
}

SUBMIT_FILES_FOR_VERIFICATION_TOOL = {
    "type": "function",
    "function": {
        "name": "submit_files_for_verification",
        "description": "Завершить фазу 1 и передать список файлов для проверки",
        "parameters": {
            "type": "object",
            "properties": {
                "files": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                            "file_path": {"type": "string", "description": "Путь к файлу в репозитории"},
                            "branch": {"type": "string", "default": "main"},
                        },
                        "required": ["repo", "file_path"],
                    },
                    "description": "Список файлов для проверки во 2 фазе",
                },
                "commits": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                            "commit_sha": {"type": "string", "description": "SHA коммита"},
                            "branch": {"type": "string", "default": "main"},
                        },
                        "required": ["repo", "commit_sha"],
                    },
                    "description": "Список коммитов для проверки во 2 фазе",
                },
                "criteria": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": {"type": "string", "description": "Идентификатор критерия (например C1)"},
                            "requirement": {
                                "type": "string",
                                "enum": ["must", "optional"],
                                "description": "Тип критерия: must или optional",
                            },
                            "text": {"type": "string", "description": "Формулировка критерия"},
                        },
                        "required": ["id", "requirement", "text"],
                    },
                    "description": "Чек-лист критериев из ТЗ",
                },
                "reasoning": {
                    "type": "string",
                    "description": "Краткое объяснение почему эти файлы нужно проверить",
                },
            },
            "required": ["files", "reasoning"],
        },
    },
}

PHASE1_BASE_FILES = 8
PHASE1_MAX_FILES_CAP = 16
PHASE1_BASE_RETRIES = 1
PHASE1_MAX_RETRIES_CAP = 2

PHASE1_TOOLS = [
    LIST_REPOS_TOOL,
    SEARCH_CODE_TOOL,
    LIST_REPO_FILES_TOOL,
    SEARCH_FILES_BY_NAME_TOOL,
    LIST_BRANCHES_TOOL,
    GET_EMPLOYEE_COMMITS_TOOL,
    GET_FILE_BLAME_TOOL,
    GET_COMMIT_DETAILS_TOOL,
    GET_FILE_HISTORY_TOOL,
    SUBMIT_FILES_FOR_VERIFICATION_TOOL,
]

PHASE2_TOOLS = [
    GET_FILE_LINES_TOOL,
    SEARCH_IN_FILES_TOOL,
    APPEND_EVIDENCE_TOOL,
    SET_CRITERION_STATUS_TOOL,
    GET_FILE_CONTENT_FULL_TOOL,
    GET_COMMIT_FILES_FULL_TOOL,
    GET_FILE_BLAME_TOOL,
    GET_FILE_HISTORY_TOOL,
    OPEN_OFFICE_TOOL,
    REQUEST_PHASE1_RETRY_TOOL,
    VERIFY_COMPLETION_TOOL,
]


def _build_phase1_user_prompt(
    task_description: str,
    criteria: list[dict[str, str]] | None = None,
) -> str:
    criteria_lines = ""
    if criteria:
        criteria_lines = "\n".join(
            [
                f"- {item.get('id', '')}: [{item.get('requirement', 'must')}] {item.get('text', '')}"
                for item in criteria
            ]
        )
        criteria_lines = (
            "Чек-лист критериев (используй без изменений):\n"
            f"{criteria_lines}\n\n"
        )
    return (
        "Фаза 1. Найди файлы, реализующие следующую задачу, "
        "и передай их на проверку:\n\n"
        f"{task_description}\n\n"
        f"{criteria_lines}".rstrip()
    )


def _build_phase1_system_prompt(
    assignee_username: str,
    has_cached_criteria: bool = False,
    phase1_files_limit: int = PHASE1_BASE_FILES,
) -> str:
    criteria_note = ""
    if has_cached_criteria:
        criteria_note = (
            "\nКРИТЕРИИ:\n"
            "- Чек-лист критериев уже подготовлен и передан в user prompt.\n"
            "- Используй его как есть, НЕ создавай новые критерии и НЕ меняй формулировки.\n"
        )
    return f"""Ты - AI агент фазы 1 (поиск файлов для проверки). Твоя задача - найти минимальный список файлов, которые нужно проверить на соответствие ТЗ. НЕ открывай содержимое файлов и НЕ оценивай выполнение задачи.

ТВОЯ ЗАДАЧА (ФАЗА 1):
1. Изучи описание задачи
2. Найди файлы/код, которые потенциально реализуют требования задачи
3. Убедись, что файлы имеют отношение к исполнителю (используй get_employee_commits, get_file_blame, get_file_history)
4. Сформируй чек-лист критериев из ТЗ (id, must/optional, формулировка)
5. При возможности выбери релевантные коммиты исполнителя (repo + commit_sha + branch)
6. Заверши фазу 1 вызовом submit_files_for_verification и передай список файлов/коммитов и критерии
{criteria_note}

ОГРАНИЧЕНИЯ:
- Ищи только код, написанный исполнителем: {assignee_username}
- Файл принадлежит исполнителю, если он делал хотя бы один коммит в этот файл
- Не открывай содержимое файлов (get_file_content/get_file_content_full запрещены в фазе 1)
- Верни минимальный список (желательно <= {phase1_files_limit})

ПОСЛЕДОВАТЕЛЬНОСТЬ ДЕЙСТВИЙ:
1. list_repos - получить список репозиториев
2. get_employee_commits - узнать где работал исполнитель (покажет коммиты с файлами)
3. search_code / list_repo_files / search_files_by_name - найти файлы по ключевым словам из ТЗ
   Если используешь list_repo_files, обходи страницы через cursor/limit до next_cursor = null
4. get_commit_details - если нужны подробности конкретного коммита
5. get_file_blame / get_file_history - подтвердить авторство файла
6. submit_files_for_verification - завершить фазу 1 и передать список файлов/коммитов и критерии

ВАЖНО:
- Если не можешь найти файлы - вызови submit_files_for_verification с пустым списком
- Всегда передавай критерии в submit_files_for_verification
- Если подходящие коммиты найдены, передай их в commits
- Не выдумывай файлы - используй только реально найденные
"""


def _build_phase2_system_prompt(assignee_username: str) -> str:
    return f"""Ты - AI агент фазы 2 (проверка выполнения). Тебе передан список файлов для проверки. Твоя задача - проверить соответствие ТЗ, экономя контекст, и завершить проверку.

ТВОЯ ЗАДАЧА (ФАЗА 2):
1. Изучи описание задачи.
2. Если переданы коммиты — используй get_commit_files_full и опирайся на diff/контент из коммита.
3. Если коммиты не переданы — читай файлы ПО СТРОКАМ через get_file_lines и ищи через search_in_files.
4. Убедись, что код принадлежит исполнителю (get_file_blame / get_file_history).
5. После каждого найденного соответствия сразу сохраняй доказательство через append_evidence,
   затем фиксируй статус критерия через set_criterion_status.
6. Когда уверен, что всё проверено — вызови verify_completion и передай список проверенных файлов/коммитов.

ОГРАНИЧЕНИЯ:
- Ищи только код, написанный исполнителем: {assignee_username}
- Файл принадлежит исполнителю, если он делал хотя бы один коммит в этот файл
- Работай ТОЛЬКО с переданным списком файлов/коммитов (не ищи новые)
- Confidence должен быть > 75% для успешного закрытия
- get_file_content_full используй только для маленьких файлов (до {MAX_FILE_CONTENT_FULL_LINES} строк и {MAX_FILE_CONTENT_FULL_CHARS} символов),
  иначе используй get_file_lines

ИНСТРУМЕНТЫ:
- get_file_lines: Читать файл порциями по строкам
- search_in_files: Поиск внутри переданных файлов
- append_evidence: Сохранить доказательство (в журнал)
- set_criterion_status: Сохранить статус критерия
- get_commit_files_full: Полные изменения коммита
- get_file_blame: Авторы файла (проверить владение)
- get_file_history: История изменений файла
- open_office: Открыть офисные документы (PDF, Word, Excel) и извлечь текст
- request_phase1_retry: Запросить повтор фазы 1, если файлов недостаточно для уверенной проверки
- verify_completion: Финальный шаг с итогом проверки

ВАЖНО:
- Если файлов недостаточно для уверенного ответа - объясни это и поставь confidence < 75.
- Если невозможно сделать уверенный вывод из переданных файлов, но видишь что нужно проверить другие файлы,
  вызови request_phase1_retry и укажи полное reasoning + кратко чего не хватает (missing_context),
  а также список файлов и коммитов, которые уже проверил (files_checked, commits_checked).
- Правило: если по критерию нет доказательства в коде/диффе — этот критерий считается НЕ выполненным.
- Для каждого критерия из чек-листа (особенно must) добавь минимум одно evidence с criterion_id,
  РОВНО равным ID критерия (например "C3") без добавления текста/описаний.
- В evidence обязательно указывай repo, file_path и либо line range (start_line/end_line), либо snippet.
- snippet должен быть точным фрагментом кода без diff-маркеров (+/-/@@).
- Если evidence относится к коммиту, укажи commit_sha (тогда проверка идет по снимку коммита).
- В контексте модели держи только: статусы критериев, evidence IDs, текущие cursor-позиции.
  Любые уже сохраненные фрагменты кода удаляй из контекста после append_evidence.
- В verify_completion можно передать пустые массивы criteria_results/evidence, если всё уже сохранено
  через append_evidence и set_criterion_status.
"""


def _build_phase2_user_prompt(
    task_description: str,
    files: list[dict[str, str]],
    commits: list[dict[str, str]] | None = None,
    criteria: list[dict[str, str]] | None = None,
) -> str:
    files_lines = "\n".join(
        [
            f"- repo: {item['repo']}, file_path: {item['file_path']}, branch: {item['branch']}"
            for item in files
        ]
    )
    if not files_lines:
        files_lines = "—"
    commits_lines = ""
    if commits:
        commits_lines = "\n".join(
            [
                f"- repo: {item['repo']}, commit_sha: {item['commit_sha']}, branch: {item['branch']}"
                for item in commits
            ]
        )
        commits_lines = f"Список коммитов для проверки (Фаза 2):\n{commits_lines}\n\n"
    criteria_lines = ""
    if criteria:
        criteria_lines = "\n".join(
            [
                f"- {item.get('id', '')}: [{item.get('requirement', 'must')}] {item.get('text', '')}"
                for item in criteria
            ]
        )
        criteria_lines = f"Чек-лист критериев:\n{criteria_lines}\n\n"
    return (
        "Описание задачи:\n"
        f"{task_description}\n\n"
        f"{criteria_lines}"
        f"{commits_lines}"
        "Список файлов для проверки (Фаза 2):\n"
        f"{files_lines}\n\n"
        "Проверь ТОЛЬКО эти файлы/коммиты. "
        "Если коммиты переданы, используй get_commit_files_full. "
        "Иначе читай файлы порциями через get_file_lines и используй search_in_files."
    )


def _build_phase1_retry_user_prompt(
    task_description: str,
    retry_reasoning: str,
    missing_context: str,
    files_checked: list[str],
    commits_checked: list[str],
    criteria: list[dict[str, str]] | None = None,
    phase1_files_limit: int = PHASE1_BASE_FILES,
) -> str:
    trimmed_files = files_checked[:phase1_files_limit]
    files_lines = "\n".join(f"- {path}" for path in trimmed_files) if trimmed_files else "—"
    trimmed_commits = commits_checked[:phase1_files_limit]
    commits_lines = "\n".join(f"- {value}" for value in trimmed_commits) if trimmed_commits else "—"
    criteria_lines = ""
    if criteria:
        criteria_lines = "\n".join(
            [
                f"- {item.get('id', '')}: [{item.get('requirement', 'must')}] {item.get('text', '')}"
            for item in criteria
            ]
        )
        criteria_lines = f"Чек-лист критериев:\n{criteria_lines}\n\n"
    return (
        "Фаза 1 (повтор). Найди дополнительные файлы, реализующие задачу, "
        "учитывая выводы из фазы 2.\n\n"
        "Описание задачи:\n"
        f"{task_description}\n\n"
        f"{criteria_lines}"
        "Полное reasoning из фазы 2:\n"
        f"{retry_reasoning}\n\n"
        "Чего не хватило (missing_context):\n"
        f"{missing_context}\n\n"
        "Уже проверенные файлы (обрезанный список, без содержимого):\n"
        f"{files_lines}\n\n"
        "Уже проверенные коммиты (обрезанный список):\n"
        f"{commits_lines}\n\n"
        "Найди дополнительные файлы/коммиты и вызови submit_files_for_verification."
    )


_PHASE1_TECH_MARKERS = (
    "api",
    "endpoint",
    "service",
    "migration",
    "schema",
    "sql",
    "redis",
    "queue",
    "worker",
    "retry",
    "cache",
    "auth",
    "token",
    "pagination",
    "webhook",
    "diff",
    "evidence",
    "criteria",
    "prompt",
    "tool",
    "background",
)


def _compute_phase1_profile(
    task_description: str,
    criteria: list[dict[str, str]] | None = None,
) -> dict[str, int]:
    description = (task_description or "").strip()
    criteria_count = len(criteria or [])
    score = 0

    list_like_lines = sum(
        1
        for line in description.splitlines()
        if line.strip().startswith(("-", "*", "1.", "2.", "3."))
    )
    if len(description) >= 900 or description.count("\n") >= 10 or list_like_lines >= 5:
        score += 1

    lowered = description.lower()
    marker_hits = sum(1 for marker in _PHASE1_TECH_MARKERS if marker in lowered)
    if criteria_count >= 5 or marker_hits >= 6:
        score += 1

    score = max(0, min(2, score))
    files_limit = min(PHASE1_MAX_FILES_CAP, PHASE1_BASE_FILES + score * 4)
    retries_limit = min(PHASE1_MAX_RETRIES_CAP, PHASE1_BASE_RETRIES + (1 if score >= 1 else 0))
    return {
        "score": score,
        "files_limit": files_limit,
        "retries_limit": retries_limit,
        "marker_hits": marker_hits,
        "criteria_count": criteria_count,
    }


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
    db: AsyncSession, workspace_id: str, query: str, repo: str, branch: str,
    language: str | None = None, page: int = 1
) -> str:
    git_service = GitProviderService(db)
    try:
        results = await git_service.search_code(
            workspace_id, repo, query, branch, per_page=10, page=page, language=language
        )
        if not results:
            return f"Код по запросу '{query}' не найден в {repo}."
        result_text = f"Результаты поиска '{query}'"
        if language:
            result_text += f" (язык: {language})"
        result_text += f" (страница {page}):\n\n"
        for item in results[:10]:
            result_text += f"📄 {item['file_path']}\n"
            if item.get("author"):
                result_text += f"   Автор: {item['author']}\n"
            if item.get("snippet"):
                snippet = item["snippet"][:300] + "..." if len(item["snippet"]) > 300 else item["snippet"]
                result_text += f"   Сниппет: {snippet}\n"
            result_text += "\n"
        if results and results[0].get("total_count"):
            result_text += f"Всего найдено: {results[0]['total_count']} результатов\n"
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


async def _execute_get_file_content_full(
    db: AsyncSession, workspace_id: str, repo: str, file_path: str, branch: str
) -> str | dict[str, Any]:
    """Get file content with hard guard for large files."""
    git_service = GitProviderService(db)
    try:
        content = await git_service.get_file_content(workspace_id, repo, file_path, branch)
        if content is None:
            return f"Файл {file_path} не найден."
        total_chars = len(content)
        total_lines = len(content.splitlines())
        if total_lines > MAX_FILE_CONTENT_FULL_LINES or total_chars > MAX_FILE_CONTENT_FULL_CHARS:
            return {
                "error": "file_too_large_for_full_content",
                "repo": repo,
                "file_path": file_path,
                "branch": branch,
                "total_lines": total_lines,
                "chars": total_chars,
                "limits": {
                    "max_lines": MAX_FILE_CONTENT_FULL_LINES,
                    "max_chars": MAX_FILE_CONTENT_FULL_CHARS,
                },
                "instruction": (
                    "Файл слишком большой для get_file_content_full. "
                    "Используй get_file_lines порциями (например по 200-400 строк)."
                ),
            }
        contributors = await git_service.get_file_contributors(workspace_id, repo, file_path, branch)
        result_text = f"📄 Файл: {file_path}\n\n"
        if contributors:
            result_text += "Авторы (кто изменял файл):\n"
            for contrib in contributors[:5]:
                result_text += f"  • {contrib['author']} ({contrib['date']})\n"
            result_text += "\n"
        result_text += f"Содержимое:\n```\n{content}\n```"
        return result_text
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


async def _execute_get_file_lines(
    db: AsyncSession,
    workspace_id: str,
    repo: str,
    file_path: str,
    branch: str,
    start_line: int | None,
    end_line: int | None,
    max_lines: int | None,
) -> dict[str, Any] | str:
    git_service = GitProviderService(db)
    try:
        content = await git_service.get_file_content(workspace_id, repo, file_path, branch)
        if content is None:
            return f"Файл {file_path} не найден."
        lines = content.splitlines()
        total_lines = len(lines)
        if total_lines == 0:
            return {
                "total_lines": 0,
                "returned_start": 0,
                "returned_end": 0,
                "content": "",
            }

        requested_start = 1
        if isinstance(start_line, int):
            requested_start = start_line
        requested_end: int | None = end_line if isinstance(end_line, int) else None
        max_lines_value = max_lines if isinstance(max_lines, int) else MAX_FILE_LINES_PER_TOOL
        max_lines_value = max(1, min(MAX_FILE_LINES_PER_TOOL, max_lines_value))

        requested_start = max(1, min(total_lines, requested_start))
        if requested_end is None or requested_end < requested_start:
            requested_end = min(total_lines, requested_start + max_lines_value - 1)
        else:
            requested_end = min(total_lines, requested_end, requested_start + max_lines_value - 1)

        sliced = lines[requested_start - 1 : requested_end]
        return {
            "total_lines": total_lines,
            "returned_start": requested_start,
            "returned_end": requested_end,
            "content": "\n".join(sliced),
        }
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


async def _execute_search_in_files(
    db: AsyncSession,
    workspace_id: str,
    repo: str,
    file_paths: list[str] | None,
    branch: str,
    query: str,
    case_sensitive: bool | None,
    max_hits: int | None,
    allowed_branch_hints: dict[str, list[str]] | None = None,
) -> list[dict[str, Any]] | str:
    if not query:
        return "Пустой поисковый запрос."
    if not file_paths:
        return "Не переданы файлы для поиска."

    git_service = GitProviderService(db)
    results: list[dict[str, Any]] = []
    missing_files: list[dict[str, Any]] = []
    hits_limit = max_hits if isinstance(max_hits, int) else DEFAULT_SEARCH_MAX_HITS
    hits_limit = max(1, min(50, hits_limit))
    needle = query if case_sensitive else query.lower()

    try:
        for file_path in file_paths:
            normalized_path = _normalize_allowlist_path(repo, str(file_path))
            candidate_branches: list[str] = [branch]
            hinted_branches = (allowed_branch_hints or {}).get(normalized_path, [])
            if isinstance(hinted_branches, list):
                for hinted in hinted_branches:
                    hinted_value = str(hinted).strip()
                    if hinted_value and hinted_value not in candidate_branches:
                        candidate_branches.append(hinted_value)

            content = None
            used_branch = branch
            attempted_branches: list[str] = []
            for candidate_branch in candidate_branches:
                attempted_branches.append(candidate_branch)
                content = await git_service.get_file_content(
                    workspace_id, repo, normalized_path, candidate_branch
                )
                if content is not None:
                    used_branch = candidate_branch
                    break
            if content is None:
                missing_files.append(
                    {
                        "file_path": normalized_path,
                        "attempted_branches": attempted_branches,
                    }
                )
                continue
            for idx, line in enumerate(content.splitlines(), start=1):
                haystack = line if case_sensitive else line.lower()
                if needle in haystack:
                    results.append(
                        {
                            "file_path": normalized_path,
                            "branch": used_branch,
                            "line_number": idx,
                            "line_text": line[:300],
                        }
                    )
                    if len(results) >= hits_limit:
                        break
            if len(results) >= hits_limit:
                break
        if not results:
            if missing_files:
                missing_preview = ", ".join(
                    item["file_path"] for item in missing_files[:5]
                )
                return (
                    f"Совпадений по запросу '{query}' не найдено. "
                    f"Не удалось прочитать {len(missing_files)} файлов "
                    f"(возможно неверная ветка: '{branch}'). "
                    f"Проверь branch. Примеры файлов: {missing_preview}"
                )
            return f"Совпадений по запросу '{query}' не найдено."
        return results
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


async def _execute_list_repo_files(
    db: AsyncSession,
    workspace_id: str,
    repo: str,
    branch: str,
    path: str,
    recursive: bool = False,
    max_depth: int = 3,
    extensions: list[str] | None = None,
    cursor: int = 0,
    limit: int = 100,
) -> dict[str, Any] | str:
    # Clamp max_depth to valid range [1, 5]
    max_depth = max(1, min(max_depth, 5))
    try:
        cursor_value = int(cursor)
    except (TypeError, ValueError):
        cursor_value = 0
    try:
        limit_value = int(limit)
    except (TypeError, ValueError):
        limit_value = 100
    cursor = max(0, cursor_value)
    limit = max(1, min(300, limit_value))
    
    git_service = GitProviderService(db)
    try:
        _, tree = await git_service.get_repo_tree(workspace_id, repo, branch, path)
        if not tree:
            return {
                "repo": repo,
                "branch": branch,
                "path": path or "",
                "recursive": bool(recursive),
                "max_depth": max_depth,
                "extensions": extensions or [],
                "total": 0,
                "cursor": cursor,
                "limit": limit,
                "next_cursor": None,
                "items": [],
                "message": f"Файлы в {repo}/{path or '(root)'} не найдены.",
            }
        
        # Filter by depth if recursive
        if recursive and max_depth > 0:
            base_depth = path.count("/") if path else 0
            max_allowed_depth = base_depth + max_depth
            tree = [
                item for item in tree
                if item.get("path", "").count("/") <= max_allowed_depth
            ]
        elif not recursive:
            # Only show items at current level
            base_depth = path.count("/") + 1 if path else 1
            tree = [
                item for item in tree
                if item.get("path", "").count("/") == base_depth - 1 or
                (item.get("path", "").count("/") == base_depth and item.get("type") == "blob")
            ]
        
        # Filter by extensions if specified
        if extensions:
            # Normalize extensions to start with dot
            normalized_exts = [ext if ext.startswith('.') else f'.{ext}' for ext in extensions]
            tree = [
                item for item in tree
                if item.get("type") == "tree" or  # Keep directories
                any(item.get("path", "").endswith(ext) for ext in normalized_exts)
            ]
        
        tree = sorted(tree, key=lambda item: item.get("path", ""))
        total = len(tree)
        page_items = tree[cursor : cursor + limit]
        next_cursor = cursor + len(page_items)
        if next_cursor >= total:
            next_cursor = None
        print(
            "[FILE-FINDER][PHASE1-RETRIEVAL] "
            f"tool=list_repo_files repo={repo} branch={branch} path={path or '(root)'} "
            f"cursor={cursor} limit={limit} total={total} next_cursor={next_cursor}",
            flush=True,
        )

        return {
            "repo": repo,
            "branch": branch,
            "path": path or "",
            "recursive": bool(recursive),
            "max_depth": max_depth,
            "extensions": extensions or [],
            "total": total,
            "cursor": cursor,
            "limit": limit,
            "next_cursor": next_cursor,
            "items": [
                {
                    "path": item.get("path", item.get("name", "")),
                    "type": item.get("type", ""),
                    "name": item.get("name", ""),
                }
                for item in page_items
            ],
        }
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


async def _execute_search_files_by_name(
    db: AsyncSession, workspace_id: str, repo: str, pattern: str, branch: str
) -> str:
    """Search files by glob pattern."""
    
    git_service = GitProviderService(db)
    try:
        _, tree = await git_service.get_repo_tree(workspace_id, repo, branch, "")
        if not tree:
            return f"Файлы в {repo} не найдены."
        
        # Filter only blobs (files, not directories)
        files = [item for item in tree if item.get("type") == "blob"]
        
        # Apply glob pattern matching
        matched = []
        for item in files:
            file_path = item.get("path", item.get("name", ""))
            file_name = file_path.split("/")[-1] if "/" in file_path else file_path
            # Match against both full path and filename
            if fnmatch.fnmatch(file_name.lower(), pattern.lower()) or fnmatch.fnmatch(file_path.lower(), pattern.lower()):
                matched.append(file_path)
        
        if not matched:
            return f"Файлы по паттерну '{pattern}' в {repo} не найдены."
        
        result_text = f"Найдено файлов по паттерну '{pattern}' в {repo}: {len(matched)}\n\n"
        for file_path in matched[:50]:
            result_text += f"📄 {file_path}\n"
        if len(matched) > 50:
            result_text += f"\n... и ещё {len(matched) - 50} файлов"
        return result_text
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


async def _execute_list_branches(
    db: AsyncSession, workspace_id: str, repo: str
) -> str:
    """List repository branches."""
    git_service = GitProviderService(db)
    try:
        _, branches = await git_service.list_branches_edge(workspace_id, repo)
        if not branches:
            return f"Ветки в {repo} не найдены."
        
        result_text = f"Ветки репозитория {repo}:\n\n"
        for branch in branches[:30]:
            branch_name = branch.get("name", "")
            is_default = branch.get("default", False)
            marker = " ⭐ (default)" if is_default else ""
            result_text += f"• {branch_name}{marker}\n"
        if len(branches) > 30:
            result_text += f"\n... и ещё {len(branches) - 30} веток"
        return result_text
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


def _parse_commit_datetime(value: str) -> datetime:
    if not value:
        return datetime.min.replace(tzinfo=timezone.utc)
    try:
        cleaned = value[:-1] + "+00:00" if value.endswith("Z") else value
        parsed = datetime.fromisoformat(cleaned)
    except ValueError:
        return datetime.min.replace(tzinfo=timezone.utc)
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed


async def _execute_get_employee_commits(
    db: AsyncSession,
    workspace_id: str,
    git_username: str,
    days: int = 7,
    repo: str | None = None,
) -> str:
    """Get employee commits across all branches (up to 15 per repo)."""
    if not git_username:
        return "Ошибка: git_username обязателен."
    git_service = GitProviderService(db)
    try:
        _, all_repos = await git_service.list_repos_edge(workspace_id)
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"

    if not all_repos:
        return "Репозитории не найдены."

    repos_to_search = all_repos
    if repo:
        repo_lower = repo.lower()
        exact = [
            r for r in all_repos
            if (r.get("full_name") or "").lower() == repo_lower
        ]
        if exact:
            repos_to_search = exact
        else:
            partial = [
                r for r in all_repos
                if repo_lower in (r.get("full_name") or "").lower()
            ]
            if not partial:
                return f"Репозиторий '{repo}' не найден. Используй list_repos."
            if len(partial) > 1:
                names = ", ".join([p.get("full_name", "") for p in partial[:5]])
                return f"Неоднозначное имя репозитория '{repo}'. Используй полное имя: {names}"
            repos_to_search = partial

    since = datetime.now(timezone.utc) - timedelta(days=days)
    since_iso = since.isoformat().replace("+00:00", "Z")
    git_username = git_username.lstrip("@")

    repo_results: list[dict[str, Any]] = []

    for repo_item in repos_to_search:
        repo_name = repo_item.get("full_name") or ""
        if not repo_name:
            continue

        try:
            _, branches = await git_service.list_branches_edge(workspace_id, repo_name)
        except HTTPException as e:
            print(
                f"[FILE-FINDER] list_branches_edge failed repo={repo_name}: {e.detail}",
                flush=True,
            )
            branches = [{"name": repo_item.get("default_branch", "main")}]

        repo_commits_by_sha: dict[str, dict[str, Any]] = {}

        for branch in branches:
            branch_name = branch.get("name") or ""
            if not branch_name:
                continue
            try:
                _, commits = await git_service.list_commits_since_edge(
                    workspace_id,
                    repo_name,
                    branch_name,
                    since_iso,
                    git_username,
                )
            except HTTPException as e:
                print(
                    "[FILE-FINDER] list_commits_since_edge failed "
                    f"repo={repo_name} branch={branch_name}: {e.detail}",
                    flush=True,
                )
                continue

            for commit in commits:
                sha = commit.get("sha") or ""
                if not sha:
                    continue
                commit_data = {**commit, "branch": branch_name}
                existing = repo_commits_by_sha.get(sha)
                if not existing:
                    repo_commits_by_sha[sha] = commit_data
                    continue
                if _parse_commit_datetime(commit_data.get("date", "")) > _parse_commit_datetime(
                    existing.get("date", "")
                ):
                    repo_commits_by_sha[sha] = commit_data

        if not repo_commits_by_sha:
            continue

        sorted_commits = sorted(
            repo_commits_by_sha.values(),
            key=lambda item: _parse_commit_datetime(item.get("date", "")),
            reverse=True,
        )[:15]

        commits_with_files = []
        for commit in sorted_commits:
            commit_data = {
                "sha": commit.get("sha", ""),
                "message": commit.get("message", ""),
                "date": commit.get("date", ""),
                "branch": commit.get("branch", ""),
            }
            try:
                files = await git_service.list_commit_files_basic(
                    workspace_id, repo_name, commit.get("sha", "")
                )
                commit_data["files_changed"] = [f["filename"] for f in files[:10]]
            except Exception:
                commit_data["files_changed"] = []
            commits_with_files.append(commit_data)

        if commits_with_files:
            repo_results.append({"repo": repo_name, "commits": commits_with_files})

    if not repo_results:
        return f"Коммиты от {git_username} за последние {days} дней не найдены."

    text = f"Коммиты от {git_username} за последние {days} дней:\n\n"
    for item in repo_results:
        text += f"📁 {item['repo']}:\n"
        for commit in item["commits"]:
            commit_sha = commit.get("sha", "")[:7]
            commit_date = commit.get("date", "")[:10] if commit.get("date") else ""
            commit_msg = commit.get("message", "")[:80]
            branch_name = commit.get("branch", "")
            branch_text = f", ветка: {branch_name}" if branch_name else ""
            files_changed = commit.get("files_changed", [])
            text += f"  • [{commit_sha}] {commit_msg} ({commit_date}{branch_text})\n"
            if files_changed:
                text += f"    Файлы: {', '.join(files_changed[:5])}"
                if len(files_changed) > 5:
                    text += f" и ещё {len(files_changed) - 5}"
                text += "\n"
        text += "\n"
    return text


async def _execute_get_file_blame(
    db: AsyncSession, workspace_id: str, repo: str, file_path: str, branch: str
) -> str:
    git_service = GitProviderService(db)
    try:
        contributors = await git_service.get_file_contributors(workspace_id, repo, file_path, branch)
        if not contributors:
            return (
                f"Авторы файла {file_path} не найдены для ветки '{branch}'. "
                "Проверь branch или попробуй ветку из коммита."
            )
        result_text = f"Авторы файла {file_path} (ветка: {branch}):\n\n"
        for contrib in contributors[:10]:
            sha_short = contrib.get('sha', '')[:7]
            result_text += f"• [{sha_short}] {contrib['author']} ({contrib['date']}): {contrib['message'][:50]}\n"
        return result_text
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


async def _execute_get_commit_details(
    db: AsyncSession, workspace_id: str, repo: str, commit_sha: str
) -> str:
    git_service = GitProviderService(db)
    try:
        files = await git_service.list_commit_files_basic(workspace_id, repo, commit_sha)
        # Get commit info from first commit lookup
        provider_config = await git_service.get_provider_config(workspace_id)
        timeout = httpx.Timeout(30.0)
        
        commit_info = {"sha": commit_sha, "files": files}
        
        if provider_config.provider == "github":
            async with httpx.AsyncClient(timeout=timeout) as client:
                headers = {
                    "Authorization": f"Bearer {provider_config.token}",
                    "Accept": "application/vnd.github+json",
                    "X-GitHub-Api-Version": "2022-11-28",
                }
                url = f"https://api.github.com/repos/{repo}/commits/{commit_sha}"
                response = await client.get(url, headers=headers)
                if response.status_code == 200:
                    data = response.json()
                    commit_info["author"] = data.get("commit", {}).get("author", {}).get("name", "")
                    commit_info["date"] = data.get("commit", {}).get("author", {}).get("date", "")
                    commit_info["message"] = data.get("commit", {}).get("message", "")
                    stats = data.get("stats", {})
                    commit_info["additions"] = stats.get("additions", 0)
                    commit_info["deletions"] = stats.get("deletions", 0)
        elif provider_config.provider == "gitlab":
            # Find project first
            async with httpx.AsyncClient(timeout=timeout) as client:
                api_base = provider_config.base_url or "https://gitlab.com/api/v4"
                headers = {"PRIVATE-TOKEN": provider_config.token}
                # Lookup project
                encoded = quote(repo, safe="")
                url = f"{api_base}/projects/{encoded}/repository/commits/{commit_sha}"
                response = await client.get(url, headers=headers)
                if response.status_code == 200:
                    data = response.json()
                    commit_info["author"] = data.get("author_name", "")
                    commit_info["date"] = data.get("authored_date", "")
                    commit_info["message"] = data.get("message", "")
                    stats = data.get("stats", {})
                    commit_info["additions"] = stats.get("additions", 0)
                    commit_info["deletions"] = stats.get("deletions", 0)
        
        result_text = f"Детали коммита {commit_sha[:8]}:\n\n"
        result_text += f"Автор: {commit_info.get('author', 'N/A')}\n"
        result_text += f"Дата: {commit_info.get('date', 'N/A')[:10]}\n"
        result_text += f"Сообщение: {commit_info.get('message', 'N/A')[:200]}\n"
        result_text += f"Добавлено: +{commit_info.get('additions', 0)} строк\n"
        result_text += f"Удалено: -{commit_info.get('deletions', 0)} строк\n\n"
        
        if files:
            result_text += "Изменённые файлы:\n"
            for f in files[:20]:
                status_icon = "🆕" if f.get("status") == "added" else "🗑️" if f.get("status") == "removed" else "📝"
                result_text += f"  {status_icon} {f.get('filename', '')}\n"
            if len(files) > 20:
                result_text += f"  ... и ещё {len(files) - 20} файлов\n"
        
        return result_text
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


async def _execute_get_commit_files_full(
    db: AsyncSession, workspace_id: str, repo: str, commit_sha: str, branch: str | None
) -> str:
    git_service = GitProviderService(db)
    try:
        payload = await git_service.get_commit_files_full(
            workspace_id, repo, commit_sha, branch
        )
        commit_info = payload.get("commit") or {}
        files = payload.get("files") or []

        header = [
            f"Commit: {commit_sha[:8]}",
            f"Автор: {commit_info.get('author', 'N/A')}",
            f"Дата: {(commit_info.get('date', '') or '')[:10]}",
            f"Сообщение: {(commit_info.get('message', '') or '')[:200]}",
            f"Ветка: {commit_info.get('branch', branch or 'unknown')}",
            "",
        ]

        entries: list[str] = []
        for index, file_item in enumerate(files):
            if index >= MAX_COMMIT_FILES_FULL:
                entries.append(
                    f"... [обрезано, показано {MAX_COMMIT_FILES_FULL} из {len(files)} файлов]"
                )
                break
            additions = file_item.get("additions")
            deletions = file_item.get("deletions")
            changes = ""
            if additions is not None and deletions is not None:
                changes = f"+{additions} -{deletions} changes"
            status = file_item.get("status") or "modified"
            filename = file_item.get("filename") or ""
            patch = file_item.get("patch")
            content = file_item.get("content")
            blocks: list[str] = [
                f"### File: {filename} ({status})",
                changes,
                "",
            ]
            if patch:
                blocks.extend(["```diff", patch, "```", ""])
            if content:
                blocks.extend(["```", content, "```", ""])
            entries.append("\n".join(blocks).strip())

        result = "\n".join(header)
        if entries:
            result += "\n".join(entries)
        else:
            result += "Нет файлов в коммите."
        if len(result) > MAX_COMMIT_OUTPUT_LENGTH:
            result = result[:MAX_COMMIT_OUTPUT_LENGTH] + "\n... [коммит обрезан]"
        return result
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


async def _execute_get_file_history(
    db: AsyncSession, workspace_id: str, repo: str, file_path: str, branch: str, limit: int = 10
) -> str:
    git_service = GitProviderService(db)
    try:
        # Use get_file_contributors but with more details
        contributors = await git_service.get_file_contributors(workspace_id, repo, file_path, branch, limit=limit)
        if not contributors:
            return (
                f"История изменений файла {file_path} не найдена для ветки '{branch}'. "
                "Проверь branch или попробуй ветку из коммита."
            )
        
        result_text = f"История изменений файла {file_path} (ветка: {branch}):\n\n"
        for i, contrib in enumerate(contributors, 1):
            sha_short = contrib.get('sha', '')[:7]
            result_text += f"{i}. [{sha_short}] {contrib['author']} ({contrib['date']})\n"
            result_text += f"   {contrib['message'][:80]}\n"
        return result_text
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


# === Office Document Parsing ===

OFFICE_EXTENSIONS = {".pdf", ".docx", ".xlsx", ".xls"}
MAX_OFFICE_CONTENT_LENGTH = 11900
MAX_OFFICE_FILE_SIZE = 50 * 1024 * 1024  # 50MB
MAX_COMMIT_OUTPUT_LENGTH = 14000
MAX_COMMIT_FILES_FULL = 25
MAX_FILE_CONTENT_FULL_LINES = 350
MAX_FILE_CONTENT_FULL_CHARS = 12000


def _parse_pdf(content: bytes) -> str:
    """Extract text from PDF file."""
    try:
        from pypdf import PdfReader
        reader = PdfReader(io.BytesIO(content))
        text_parts = []
        for page in reader.pages[:50]:  # Max 50 pages
            text = page.extract_text()
            if text:
                text_parts.append(text)
        return "\n".join(text_parts)
    except Exception as e:
        return f"Ошибка при чтении PDF: {e}"


def _parse_docx(content: bytes) -> str:
    """Extract text from Word document."""
    try:
        from docx import Document as DocxDocument
        doc = DocxDocument(io.BytesIO(content))
        paragraphs = [p.text for p in doc.paragraphs if p.text.strip()]
        return "\n".join(paragraphs)
    except Exception as e:
        return f"Ошибка при чтении DOCX: {e}"


def _parse_xlsx(content: bytes) -> str:
    """Extract data from Excel file."""
    try:
        from openpyxl import load_workbook
        wb = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
        text_parts = []
        for sheet_name in wb.sheetnames[:5]:  # Max 5 sheets
            sheet = wb[sheet_name]
            text_parts.append(f"--- Лист: {sheet_name} ---")
            rows_collected = 0
            for row in sheet.iter_rows(values_only=True):
                if rows_collected >= 300:  # Max 300 rows per sheet
                    text_parts.append("... [обрезано]")
                    break
                row_text = " | ".join(str(cell) if cell is not None else "" for cell in row)
                if row_text.strip():
                    text_parts.append(row_text)
                    rows_collected += 1
        wb.close()
        return "\n".join(text_parts)
    except Exception as e:
        return f"Ошибка при чтении Excel: {e}"


def _parse_office_file(file_path: str, content: bytes) -> str:
    """Determine file type and extract text."""
    extension = os.path.splitext(file_path)[1].lower()
    
    if extension == ".pdf":
        return _parse_pdf(content)
    elif extension == ".docx":
        return _parse_docx(content)
    elif extension in (".xlsx", ".xls"):
        return _parse_xlsx(content)
    else:
        return f"Неподдерживаемый формат файла: {extension}"


async def _execute_open_office(
    db: AsyncSession,
    workspace_id: str,
    repo: str,
    file_path: str,
    branch: str = "main"
) -> str:
    """Open office document and extract text."""
    # Check extension
    extension = os.path.splitext(file_path)[1].lower()
    if extension not in OFFICE_EXTENSIONS:
        return f"Файл {file_path} не является офисным документом. Поддерживаемые форматы: PDF, DOCX, XLSX"
    
    git_service = GitProviderService(db)
    try:
        content = await git_service.get_file_content_raw(
            workspace_id, repo, file_path, branch
        )
        if content is None:
            return f"Файл {file_path} не найден в репозитории {repo} (ветка: {branch})"
        
        # File size limit
        if len(content) > MAX_OFFICE_FILE_SIZE:
            return f"Файл {file_path} слишком большой ({len(content) // 1024 // 1024}MB). Максимум: 50MB"
        
        # Parse file
        text = _parse_office_file(file_path, content)
        
        # Truncate if too long
        if len(text) > MAX_OFFICE_CONTENT_LENGTH:
            text = text[:MAX_OFFICE_CONTENT_LENGTH] + "\n... [документ обрезан]"
        
        result = f"📄 Офисный документ: {file_path}\n"
        result += f"Размер: {len(content) // 1024}KB\n\n"
        result += f"Содержимое:\n{text}"
        return result
        
    except HTTPException as e:
        if e.status_code in (403, 429):
            return json.dumps({"error": "rate_limited", "message": "Превышен лимит запросов. Подождите."})
        return f"Ошибка: {e.detail}"


def _ensure_agent_state(job: FileFinderJob) -> dict[str, Any]:
    if not isinstance(job.agent_state, dict):
        job.agent_state = {}
    return job.agent_state


def _allowlist_active(job: FileFinderJob) -> bool:
    state = job.agent_state
    if not isinstance(state, dict):
        return False
    return "allowed_files" in state or "allowed_commits" in state


def _normalize_allowlist_path(repo: str, file_path: str) -> str:
    return _normalize_evidence_file_path(repo, file_path)


def _is_allowed_file(job: FileFinderJob, repo: str, file_path: str, branch: str) -> bool:
    state = job.agent_state if isinstance(job.agent_state, dict) else {}
    allowed_files = state.get("allowed_files") or []
    if not isinstance(allowed_files, list):
        return False
    normalized_target = _normalize_allowlist_path(repo, file_path)
    for item in allowed_files:
        if not isinstance(item, dict):
            continue
        item_repo = (item.get("repo") or "").strip()
        item_branch = (item.get("branch") or "main").strip()
        item_path = _normalize_allowlist_path(item_repo, item.get("file_path") or "")
        if item_repo == repo and item_branch == branch and item_path == normalized_target:
            return True
    return False


def _allowed_branches_for_file(job: FileFinderJob, repo: str, file_path: str) -> list[str]:
    state = job.agent_state if isinstance(job.agent_state, dict) else {}
    allowed_files = state.get("allowed_files") or []
    if not isinstance(allowed_files, list):
        return []
    normalized_target = _normalize_allowlist_path(repo, file_path)
    branches: list[str] = []
    for item in allowed_files:
        if not isinstance(item, dict):
            continue
        item_repo = (item.get("repo") or "").strip()
        item_branch = (item.get("branch") or "main").strip()
        item_path = _normalize_allowlist_path(item_repo, item.get("file_path") or "")
        if item_repo == repo and item_path == normalized_target and item_branch:
            if item_branch not in branches:
                branches.append(item_branch)
    return branches


def _is_allowed_file_any_branch(job: FileFinderJob, repo: str, file_path: str) -> bool:
    return bool(_allowed_branches_for_file(job, repo, file_path))


def _is_allowed_commit(job: FileFinderJob, repo: str, commit_sha: str) -> bool:
    state = job.agent_state if isinstance(job.agent_state, dict) else {}
    allowed_commits = state.get("allowed_commits") or []
    if not isinstance(allowed_commits, list):
        return False
    for item in allowed_commits:
        if not isinstance(item, dict):
            continue
        item_repo = (item.get("repo") or "").strip()
        item_sha = (item.get("commit_sha") or "").strip()
        if item_repo == repo and item_sha == commit_sha:
            return True
    return False


def _next_evidence_id(evidence_ledger: dict[str, Any]) -> str:
    max_id = 0
    for key in evidence_ledger.keys():
        if isinstance(key, str) and key.startswith("E"):
            tail = key[1:]
            if tail.isdigit():
                max_id = max(max_id, int(tail))
    return f"E{max_id + 1}"


async def _execute_tool(
    db: AsyncSession, workspace_id: str, job: FileFinderJob, tool_name: str, tool_args: dict
) -> str | dict:
    """Execute a tool and return result."""
    allowlist_enabled = _allowlist_active(job)

    def _block_file_access(repo: str, file_path: str, branch: str) -> str | None:
        if not allowlist_enabled:
            return None
        if not _is_allowed_file(job, repo, file_path, branch):
            return (
                "Запрещен доступ к файлу вне списка фазы 1. "
                "Проверяй только переданные файлы."
            )
        return None

    def _block_commit_access(repo: str, commit_sha: str) -> str | None:
        if not allowlist_enabled:
            return None
        if not _is_allowed_commit(job, repo, commit_sha):
            return (
                "Запрещен доступ к коммиту вне списка фазы 1. "
                "Проверяй только переданные коммиты."
            )
        return None

    if tool_name == "list_repos":
        return await _execute_list_repos(db, workspace_id)
    if tool_name == "search_code":
        return await _execute_search_code(
            db, workspace_id,
            tool_args.get("query", ""),
            tool_args.get("repo", ""),
            tool_args.get("branch", "main"),
            tool_args.get("language"),
            tool_args.get("page", 1),
        )
    if tool_name == "get_file_content":
        return await _execute_get_file_content(
            db, workspace_id,
            tool_args.get("repo", ""),
            tool_args.get("file_path", ""),
            tool_args.get("branch", "main"),
        )
    if tool_name == "get_file_content_full":
        repo = tool_args.get("repo", "")
        file_path = _normalize_allowlist_path(repo, tool_args.get("file_path", ""))
        branch = tool_args.get("branch", "main")
        blocked = _block_file_access(repo, file_path, branch)
        if blocked:
            return blocked
        return await _execute_get_file_content_full(
            db, workspace_id,
            repo,
            file_path,
            branch,
        )
    if tool_name == "get_file_lines":
        repo = tool_args.get("repo", "")
        file_path = _normalize_allowlist_path(repo, tool_args.get("file_path", ""))
        branch = tool_args.get("branch", "main")
        blocked = _block_file_access(repo, file_path, branch)
        if blocked:
            return blocked
        result = await _execute_get_file_lines(
            db, workspace_id,
            repo,
            file_path,
            branch,
            tool_args.get("start_line"),
            tool_args.get("end_line"),
            tool_args.get("max_lines"),
        )
        if isinstance(result, dict):
            returned_end = result.get("returned_end")
            if isinstance(returned_end, int) and returned_end > 0:
                state = _ensure_agent_state(job)
                file_cursors = state.get("file_cursors")
                if not isinstance(file_cursors, dict):
                    file_cursors = {}
                file_cursors[_normalize_allowlist_path(repo, file_path)] = returned_end
                state["file_cursors"] = file_cursors
                job.agent_state = state
                flag_modified(job, "agent_state")
        return result
    if tool_name == "search_in_files":
        repo = tool_args.get("repo", "")
        branch = tool_args.get("branch", "main")
        raw_paths = tool_args.get("file_paths")
        if isinstance(raw_paths, str):
            raw_paths = [raw_paths]
        elif raw_paths is None:
            raw_paths = []
        if not isinstance(raw_paths, list):
            return "Неверный формат file_paths. Ожидается массив строк."
        normalized_paths = [_normalize_allowlist_path(repo, str(path)) for path in raw_paths]
        allowed_branch_hints: dict[str, list[str]] = {}
        if allowlist_enabled:
            for path in normalized_paths:
                if not _is_allowed_file_any_branch(job, repo, str(path)):
                    return (
                        "Запрещен доступ к файлам вне списка фазы 1. "
                        "Проверяй только переданные файлы."
                    )
                branches = _allowed_branches_for_file(job, repo, str(path))
                if branches:
                    allowed_branch_hints[str(path)] = branches
        return await _execute_search_in_files(
            db, workspace_id,
            repo,
            [str(path) for path in normalized_paths],
            branch,
            tool_args.get("query", ""),
            tool_args.get("case_sensitive", False),
            tool_args.get("max_hits"),
            allowed_branch_hints,
        )
    if tool_name == "list_repo_files":
        return await _execute_list_repo_files(
            db, workspace_id,
            tool_args.get("repo", ""),
            tool_args.get("branch", "main"),
            tool_args.get("path", ""),
            tool_args.get("recursive", False),
            tool_args.get("max_depth", 3),
            tool_args.get("extensions"),
            tool_args.get("cursor", 0),
            tool_args.get("limit", 100),
        )
    if tool_name == "search_files_by_name":
        return await _execute_search_files_by_name(
            db, workspace_id,
            tool_args.get("repo", ""),
            tool_args.get("pattern", ""),
            tool_args.get("branch", "main"),
        )
    if tool_name == "list_branches":
        return await _execute_list_branches(
            db, workspace_id,
            tool_args.get("repo", ""),
        )
    if tool_name == "get_employee_commits":
        return await _execute_get_employee_commits(
            db, workspace_id,
            tool_args.get("git_username", ""),
            tool_args.get("days", 7),
            tool_args.get("repo"),
        )
    if tool_name == "get_file_blame":
        repo = tool_args.get("repo", "")
        file_path = _normalize_allowlist_path(repo, tool_args.get("file_path", ""))
        branch = tool_args.get("branch", "main")
        blocked = _block_file_access(repo, file_path, branch)
        if blocked:
            return blocked
        return await _execute_get_file_blame(
            db, workspace_id,
            repo,
            file_path,
            branch,
        )
    if tool_name == "get_commit_details":
        return await _execute_get_commit_details(
            db, workspace_id,
            tool_args.get("repo", ""),
            tool_args.get("commit_sha", ""),
        )
    if tool_name == "get_commit_files_full":
        repo = tool_args.get("repo", "")
        commit_sha = tool_args.get("commit_sha", "")
        blocked = _block_commit_access(repo, commit_sha)
        if blocked:
            return blocked
        return await _execute_get_commit_files_full(
            db, workspace_id,
            repo,
            commit_sha,
            tool_args.get("branch", "main"),
        )
    if tool_name == "get_file_history":
        repo = tool_args.get("repo", "")
        file_path = _normalize_allowlist_path(repo, tool_args.get("file_path", ""))
        branch = tool_args.get("branch", "main")
        blocked = _block_file_access(repo, file_path, branch)
        if blocked:
            return blocked
        return await _execute_get_file_history(
            db, workspace_id,
            repo,
            file_path,
            branch,
            tool_args.get("limit", 10),
        )
    if tool_name == "open_office":
        repo = tool_args.get("repo", "")
        file_path = _normalize_allowlist_path(repo, tool_args.get("file_path", ""))
        branch = tool_args.get("branch", "main")
        blocked = _block_file_access(repo, file_path, branch)
        if blocked:
            return blocked
        return await _execute_open_office(
            db, workspace_id,
            repo,
            file_path,
            branch,
        )
    if tool_name == "append_evidence":
        state = _ensure_agent_state(job)
        ledger = state.get("evidence_ledger")
        if not isinstance(ledger, dict):
            ledger = {}
        criterion_id = _normalize_criterion_id(tool_args.get("criterion_id") or "")
        repo = (tool_args.get("repo") or "").strip()
        file_path = _normalize_allowlist_path(repo, tool_args.get("file_path") or "")
        branch = (tool_args.get("branch") or "main").strip()
        commit_sha = (tool_args.get("commit_sha") or "").strip()
        blocked = _block_file_access(repo, file_path, branch)
        if blocked:
            return blocked
        if commit_sha:
            blocked_commit = _block_commit_access(repo, commit_sha)
            if blocked_commit:
                return blocked_commit
        summary = (tool_args.get("summary") or "").strip()
        if not criterion_id or not repo or not file_path or not summary:
            return "Не хватает данных для сохранения доказательства."
        snippet = _clean_snippet(tool_args.get("snippet") or "")
        if snippet and len(snippet) > 300:
            snippet = snippet[:300]
        try:
            start_line = int(tool_args.get("start_line")) if tool_args.get("start_line") is not None else None
        except (TypeError, ValueError):
            start_line = None
        try:
            end_line = int(tool_args.get("end_line")) if tool_args.get("end_line") is not None else None
        except (TypeError, ValueError):
            end_line = None
        has_line_range = isinstance(start_line, int) and isinstance(end_line, int)
        if not snippet and not has_line_range:
            return "Нужно указать snippet или диапазон строк (start_line/end_line)."
        evidence_id = _next_evidence_id(ledger)
        ledger[evidence_id] = {
            "criterion_id": criterion_id,
            "repo": repo,
            "commit_sha": commit_sha,
            "file_path": file_path,
            "branch": branch,
            "start_line": start_line,
            "end_line": end_line,
            "snippet": snippet,
            "summary": summary,
        }
        state["evidence_ledger"] = ledger
        job.agent_state = state
        flag_modified(job, "agent_state")
        return {"evidence_id": evidence_id}
    if tool_name == "set_criterion_status":
        state = _ensure_agent_state(job)
        criteria_state = state.get("criteria_state")
        if not isinstance(criteria_state, dict):
            criteria_state = {}
        criterion_id = _normalize_criterion_id(tool_args.get("id") or "")
        if not criterion_id:
            return "Не указан ID критерия."
        status = (tool_args.get("status") or "").strip().lower()
        if status not in ("pass", "fail", "partial", "unknown"):
            return "Недопустимый статус критерия."
        confidence = tool_args.get("confidence")
        if not isinstance(confidence, int):
            confidence = 0
        confidence = max(0, min(100, confidence))
        evidence_ids = tool_args.get("evidence_ids") or []
        if not isinstance(evidence_ids, list):
            evidence_ids = []
        criteria_state[criterion_id or ""] = {
            "status": status,
            "confidence": confidence,
            "evidence_ids": [str(eid) for eid in evidence_ids],
        }
        state["criteria_state"] = criteria_state
        job.agent_state = state
        flag_modified(job, "agent_state")
        return {
            "id": criterion_id,
            "status": status,
            "confidence": confidence,
            "evidence_ids": [str(eid) for eid in evidence_ids],
        }
    if tool_name == "request_phase1_retry":
        return {
            "type": "phase1_retry",
            "reasoning": tool_args.get("reasoning", ""),
            "missing_context": tool_args.get("missing_context", ""),
            "files_checked": tool_args.get("files_checked", []),
            "commits_checked": tool_args.get("commits_checked", []),
        }
    if tool_name == "submit_files_for_verification":
        return {
            "type": "files_selection",
            "files": tool_args.get("files", []),
            "commits": tool_args.get("commits", []),
            "reasoning": tool_args.get("reasoning", ""),
            "criteria": tool_args.get("criteria", []),
        }
    if tool_name == "verify_completion":
        # Return the completion result for processing
        return {
            "type": "completion",
            "files_found": tool_args.get("files_found", []),
            "commits_checked": tool_args.get("commits_checked", []),
            "criteria_results": tool_args.get("criteria_results", []),
            "evidence": tool_args.get("evidence", []),
            "reasoning": tool_args.get("reasoning", ""),
            "confidence": tool_args.get("confidence", 0),
        }
    return f"Unknown tool: {tool_name}"


def _normalize_phase1_files(
    raw_files: list[object] | None,
    *,
    limit: int = PHASE1_BASE_FILES,
) -> list[dict[str, str]]:
    if not raw_files:
        return []
    limit = max(PHASE1_BASE_FILES, min(PHASE1_MAX_FILES_CAP, limit))
    normalized: list[dict[str, str]] = []
    for item in raw_files:
        if isinstance(item, dict):
            repo = (item.get("repo") or item.get("repository") or "").strip()
            file_path = (item.get("file_path") or item.get("path") or "").strip()
            branch = (item.get("branch") or "main").strip()
            if repo and file_path:
                normalized.append({"repo": repo, "file_path": file_path, "branch": branch})
            continue
        if isinstance(item, str):
            text = item.strip()
            if not text:
                continue
            if "|" in text:
                parts = [part.strip() for part in text.split("|")]
                if len(parts) >= 2:
                    repo = parts[0]
                    file_path = parts[1]
                    branch = parts[2] if len(parts) > 2 and parts[2] else "main"
                    if repo and file_path:
                        normalized.append({"repo": repo, "file_path": file_path, "branch": branch})
                continue
            if ":" in text:
                repo, file_path = [part.strip() for part in text.split(":", 1)]
                if repo and file_path:
                    normalized.append({"repo": repo, "file_path": file_path, "branch": "main"})
    # Deduplicate and cap size
    seen: set[tuple[str, str, str]] = set()
    deduped: list[dict[str, str]] = []
    for item in normalized:
        key = (item["repo"], item["file_path"], item["branch"])
        if key in seen:
            continue
        seen.add(key)
        deduped.append(item)
        if len(deduped) >= limit:
            break
    return deduped


def _normalize_phase1_commits(
    raw_commits: list[object] | None,
    *,
    limit: int = PHASE1_BASE_FILES,
) -> list[dict[str, str]]:
    if not raw_commits:
        return []
    limit = max(PHASE1_BASE_FILES, min(PHASE1_MAX_FILES_CAP, limit))
    normalized: list[dict[str, str]] = []
    for item in raw_commits:
        if isinstance(item, dict):
            repo = (item.get("repo") or item.get("repository") or "").strip()
            commit_sha = (item.get("commit_sha") or item.get("sha") or "").strip()
            branch = (item.get("branch") or "main").strip()
            if repo and commit_sha:
                normalized.append({"repo": repo, "commit_sha": commit_sha, "branch": branch})
            continue
        if isinstance(item, str):
            text = item.strip()
            if not text:
                continue
            if "|" in text:
                parts = [part.strip() for part in text.split("|")]
                if len(parts) >= 2:
                    repo = parts[0]
                    commit_sha = parts[1]
                    branch = parts[2] if len(parts) > 2 and parts[2] else "main"
                    if repo and commit_sha:
                        normalized.append({"repo": repo, "commit_sha": commit_sha, "branch": branch})
                continue
            if ":" in text:
                repo, commit_sha = [part.strip() for part in text.split(":", 1)]
                if repo and commit_sha:
                    normalized.append({"repo": repo, "commit_sha": commit_sha, "branch": "main"})
    seen: set[tuple[str, str, str]] = set()
    deduped: list[dict[str, str]] = []
    for item in normalized:
        key = (item["repo"], item["commit_sha"], item["branch"])
        if key in seen:
            continue
        seen.add(key)
        deduped.append(item)
        if len(deduped) >= limit:
            break
    return deduped


def _normalize_criteria(raw_criteria: list[object] | None) -> list[dict[str, str]]:
    if not raw_criteria:
        return []
    normalized: list[dict[str, str]] = []
    for item in raw_criteria:
        if not isinstance(item, dict):
            continue
        text = (item.get("text") or item.get("criterion") or item.get("title") or "").strip()
        if not text:
            continue
        requirement = (item.get("requirement") or item.get("type") or "must").strip().lower()
        if requirement not in ("must", "optional"):
            requirement = "must"
        cid = _normalize_criterion_id(item.get("id") or item.get("key") or "")
        normalized.append({"id": cid, "requirement": requirement, "text": text})
    # Fill missing ids
    counter = 1
    for item in normalized:
        if not item["id"]:
            item["id"] = f"C{counter}"
            counter += 1
    # Deduplicate by id
    seen: set[str] = set()
    deduped: list[dict[str, str]] = []
    for item in normalized:
        if item["id"] in seen:
            continue
        seen.add(item["id"])
        deduped.append(item)
    return deduped


def _normalize_criteria_results(raw_results: list[object] | None) -> list[dict[str, str]]:
    if not raw_results:
        return []
    normalized: list[dict[str, str]] = []
    for item in raw_results:
        if not isinstance(item, dict):
            continue
        text = (item.get("text") or item.get("criterion") or item.get("title") or "").strip()
        requirement = (item.get("requirement") or item.get("type") or "must").strip().lower()
        if requirement not in ("must", "optional"):
            requirement = "must"
        status_raw = (item.get("status") or "").strip().lower()
        if status_raw in ("pass", "fail", "partial", "unknown"):
            status = status_raw
        elif any(token in status_raw for token in ("pass", "ok", "done", "выполн")):
            status = "pass"
        elif any(token in status_raw for token in ("fail", "error", "не выполн", "ошиб")):
            status = "fail"
        elif any(token in status_raw for token in ("partial", "part", "част")):
            status = "partial"
        else:
            status = "unknown"
        cid = _normalize_criterion_id(item.get("id") or item.get("key") or "")
        if not text and not cid:
            continue
        normalized.append(
            {"id": cid, "requirement": requirement, "text": text, "status": status}
        )
    counter = 1
    for item in normalized:
        if not item["id"]:
            item["id"] = f"C{counter}"
            counter += 1
    # Deduplicate by id
    seen: set[str] = set()
    deduped: list[dict[str, str]] = []
    for item in normalized:
        if item["id"] in seen:
            continue
        seen.add(item["id"])
        deduped.append(item)
    return deduped


def _normalize_evidence_file_path(repo: str, file_path: str) -> str:
    normalized = (file_path or "").strip().replace("\\", "/")
    normalized = normalized.lstrip("/")
    repo_value = (repo or "").strip()
    if repo_value:
        prefix = f"{repo_value}/"
        if normalized.startswith(prefix):
            normalized = normalized[len(prefix):]
        else:
            repo_name = repo_value.split("/")[-1]
            repo_prefix = f"{repo_name}/"
            if normalized.startswith(repo_prefix):
                normalized = normalized[len(repo_prefix):]
    return normalized


def _clean_snippet(snippet: str) -> str:
    if not snippet:
        return ""
    text = snippet.replace("\r\n", "\n").replace("\r", "\n").strip()
    lines = [line for line in text.splitlines() if line.strip() and not line.strip().startswith("```")]
    if not lines:
        return ""
    diff_like = sum(
        1
        for line in lines
        if line.lstrip().startswith(("+", "-")) and not line.lstrip().startswith(("+++", "---"))
    )
    if diff_like >= max(1, len(lines) // 2):
        cleaned: list[str] = []
        for line in lines:
            stripped = line.lstrip()
            if stripped.startswith(("+", "-")) and not stripped.startswith(("+++", "---")):
                indent = " " * (len(line) - len(stripped))
                cleaned.append(f"{indent}{stripped[1:]}")
            else:
                cleaned.append(line)
        lines = cleaned
    return "\n".join(lines).strip()


def _normalize_evidence(raw_evidence: list[object] | None) -> list[dict[str, Any]]:
    if not raw_evidence:
        return []
    normalized: list[dict[str, str]] = []
    for item in raw_evidence:
        if not isinstance(item, dict):
            continue
        criterion_id = _normalize_criterion_id(
            item.get("criterion_id") or item.get("criterionId") or item.get("criterion") or item.get("id") or ""
        )
        repo = (item.get("repo") or "").strip()
        commit_sha = (item.get("commit_sha") or item.get("commitSha") or "").strip()
        file_path = (item.get("file_path") or item.get("filePath") or "").strip()
        branch = (item.get("branch") or "main").strip()
        start_line = item.get("start_line") or item.get("startLine")
        end_line = item.get("end_line") or item.get("endLine")
        snippet = (item.get("snippet") or "").strip()
        location = (item.get("location") or item.get("block") or "").strip()
        summary = (item.get("summary") or item.get("evidence") or "").strip()
        if not criterion_id or not repo or not file_path or not summary:
            continue
        file_path = _normalize_evidence_file_path(repo, file_path)
        try:
            start_line = int(start_line) if start_line is not None else None
        except (TypeError, ValueError):
            start_line = None
        try:
            end_line = int(end_line) if end_line is not None else None
        except (TypeError, ValueError):
            end_line = None
        snippet = _clean_snippet(snippet)
        if snippet and len(snippet) > 300:
            snippet = snippet[:300]
        normalized.append(
            {
                "criterion_id": criterion_id,
                "repo": repo,
                "commit_sha": commit_sha,
                "file_path": file_path,
                "branch": branch,
                "start_line": start_line,
                "end_line": end_line,
                "snippet": snippet,
                "location": location,
                "summary": summary,
            }
        )
    return normalized


def _build_phase2_agent_state(
    criteria_list: list[dict[str, str]] | None,
    files: list[dict[str, str]],
    commits: list[dict[str, str]],
) -> dict[str, Any]:
    criteria_state: dict[str, Any] = {}
    if criteria_list:
        for item in criteria_list:
            cid = _normalize_criterion_id(item.get("id") or "")
            if not cid:
                continue
            criteria_state[cid] = {
                "status": "unknown",
                "confidence": 0,
                "evidence_ids": [],
            }

    allowed_files: list[dict[str, str]] = []
    for item in files or []:
        if not isinstance(item, dict):
            continue
        repo = (item.get("repo") or "").strip()
        file_path = (item.get("file_path") or "").strip()
        branch = (item.get("branch") or "main").strip()
        if repo and file_path:
            normalized_path = _normalize_allowlist_path(repo, file_path)
            allowed_files.append(
                {"repo": repo, "file_path": normalized_path, "branch": branch}
            )

    allowed_commits: list[dict[str, str]] = []
    for item in commits or []:
        if not isinstance(item, dict):
            continue
        repo = (item.get("repo") or "").strip()
        commit_sha = (item.get("commit_sha") or "").strip()
        branch = (item.get("branch") or "main").strip()
        if repo and commit_sha:
            allowed_commits.append(
                {"repo": repo, "commit_sha": commit_sha, "branch": branch}
            )

    return {
        "criteria_state": criteria_state,
        "evidence_ledger": {},
        "file_cursors": {},
        "allowed_files": allowed_files,
        "allowed_commits": allowed_commits,
    }


def _build_criteria_results_from_state(
    criteria_list: list[dict[str, str]] | None,
    criteria_state: dict[str, Any],
) -> list[dict[str, str]]:
    results: list[dict[str, str]] = []
    if criteria_list:
        for item in criteria_list:
            cid = _normalize_criterion_id(item.get("id") or "")
            if not cid:
                continue
            state = criteria_state.get(cid) if isinstance(criteria_state, dict) else {}
            status = (state.get("status") or "unknown").strip().lower()
            if status not in ("pass", "fail", "partial", "unknown"):
                status = "unknown"
            results.append(
                {
                    "id": cid,
                    "requirement": item.get("requirement", "must"),
                    "text": item.get("text", ""),
                    "status": status,
                }
            )
        return results

    for cid, state in sorted(criteria_state.items()):
        status = (state.get("status") or "unknown").strip().lower()
        if status not in ("pass", "fail", "partial", "unknown"):
            status = "unknown"
        results.append(
            {
                "id": cid,
                "requirement": "must",
                "text": "",
                "status": status,
            }
        )
    return results


def _merge_evidence(
    ledger_evidence: list[dict[str, Any]],
    provided_evidence: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    merged: list[dict[str, Any]] = []
    seen: set[tuple[Any, ...]] = set()

    def _key(item: dict[str, Any]) -> tuple[Any, ...]:
        return (
            item.get("criterion_id"),
            item.get("repo"),
            item.get("file_path"),
            item.get("start_line"),
            item.get("end_line"),
            item.get("snippet"),
            item.get("summary"),
        )

    for item in ledger_evidence + provided_evidence:
        if not isinstance(item, dict):
            continue
        key = _key(item)
        if key in seen:
            continue
        seen.add(key)
        merged.append(item)
    return merged


def _hash_snippet(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8", errors="replace")).hexdigest()


def _normalize_criterion_id(value: str) -> str:
    raw = (value or "").strip().upper()
    if not raw:
        return ""
    # Try to extract a canonical C<number> even if extra text is present.
    match = re.search(r"C[^0-9]*([0-9]+)", raw)
    if match:
        return f"C{match.group(1)}"
    match = re.search(r"([0-9]+)", raw)
    if match:
        return f"C{match.group(1)}"
    raw = re.sub(r"^[^A-Z0-9]+|[^A-Z0-9]+$", "", raw)
    raw = raw.replace(" ", "")
    if re.fullmatch(r"C?\d+", raw):
        digits = raw[1:] if raw.startswith("C") else raw
        return f"C{digits}"
    return raw


def _find_snippet_line_range(lines: list[str], snippet: str) -> tuple[int, int] | None:
    snippet_lines = [line.strip() for line in snippet.splitlines() if line.strip()]
    if not snippet_lines:
        return None
    max_start = len(lines) - len(snippet_lines)
    if max_start < 0:
        return None
    for idx in range(max_start + 1):
        if lines[idx].strip() != snippet_lines[0]:
            continue
        matched = True
        for offset, snippet_line in enumerate(snippet_lines[1:], start=1):
            if lines[idx + offset].strip() != snippet_line:
                matched = False
                break
        if matched:
            return idx + 1, idx + len(snippet_lines)
    return None


async def _validate_and_enrich_evidence(
    db: AsyncSession,
    workspace_id: str,
    evidence: list[dict[str, Any]],
    default_branch: str | None = None,
) -> tuple[list[dict[str, Any]], dict[str, list[dict[str, Any]]]]:
    """Validate evidence against current file content and enrich with hashes."""
    if not evidence:
        return [], {}

    git_service = GitProviderService(db)
    content_cache: dict[tuple[str, str, str], str | None] = {}
    enriched: list[dict[str, Any]] = []
    valid_map: dict[str, list[dict[str, Any]]] = {}

    def _candidate_refs(commit_sha: str, branch: str, fallback: str | None) -> list[str]:
        refs: list[str] = []
        for ref in (commit_sha, branch, fallback, "main", "master"):
            if ref and ref not in refs:
                refs.append(ref)
        return refs

    for item in evidence:
        repo = item.get("repo") or ""
        file_path = item.get("file_path") or ""
        branch = item.get("branch") or "main"
        commit_sha = item.get("commit_sha") or ""
        start_line = item.get("start_line")
        end_line = item.get("end_line")
        snippet = item.get("snippet") or ""
        location = item.get("location") or ""
        criterion_id = item.get("criterion_id") or ""
        had_line_range = isinstance(start_line, int) and isinstance(end_line, int)
        entry: dict[str, Any] = dict(item)
        entry["valid"] = False
        entry["validation_error"] = ""

        if not repo or not file_path:
            entry["validation_error"] = "missing_repo_or_file"
            enriched.append(entry)
            continue

        content = None
        resolved_ref = ""
        for ref in _candidate_refs(commit_sha, branch, default_branch):
            cache_key = (repo, ref, file_path)
            if cache_key not in content_cache:
                try:
                    content_cache[cache_key] = await git_service.get_file_content(
                        workspace_id, repo, file_path, ref
                    )
                except HTTPException:
                    content_cache[cache_key] = None
            content = content_cache.get(cache_key)
            if content:
                resolved_ref = ref
                break

        if not content:
            entry["validation_error"] = "file_not_found_or_unavailable"
            enriched.append(entry)
            continue
        if resolved_ref:
            if commit_sha and resolved_ref != commit_sha:
                entry["commit_sha"] = ""
                entry["branch"] = resolved_ref
            elif not commit_sha and resolved_ref != branch:
                entry["branch"] = resolved_ref

        lines = content.splitlines()
        snippet_text = ""

        line_range_valid = False
        if isinstance(start_line, int) and isinstance(end_line, int):
            if 1 <= start_line <= end_line <= len(lines):
                snippet_text = "\n".join(lines[start_line - 1 : end_line])
                line_range_valid = True
            else:
                start_line = None
                end_line = None

        if not line_range_valid:
            if snippet:
                # Try exact snippet match first
                idx = content.find(snippet)
                if idx != -1:
                    prefix = content[:idx]
                    start_line = prefix.count("\n") + 1
                    end_line = start_line + snippet.count("\n")
                    snippet_text = snippet
                    entry["start_line"] = start_line
                    entry["end_line"] = end_line
                    line_range_valid = True
                else:
                    # Fallback: match by stripped lines
                    line_range = _find_snippet_line_range(lines, snippet)
                    if line_range:
                        start_line, end_line = line_range
                        snippet_text = "\n".join(lines[start_line - 1 : end_line])
                        entry["start_line"] = start_line
                        entry["end_line"] = end_line
                        line_range_valid = True
                    elif location:
                        found_line = next(
                            (idx for idx, line in enumerate(lines) if location in line),
                            None,
                        )
                        if found_line is not None:
                            start_line = found_line + 1
                            end_line = start_line
                            snippet_text = lines[found_line]
                            entry["start_line"] = start_line
                            entry["end_line"] = end_line
                            line_range_valid = True
                        else:
                            entry["validation_error"] = "snippet_not_found"
                    else:
                        entry["validation_error"] = "snippet_not_found"

            elif location:
                found_line = next(
                    (idx for idx, line in enumerate(lines) if location in line),
                    None,
                )
                if found_line is not None:
                    start_line = found_line + 1
                    end_line = start_line
                    snippet_text = lines[found_line]
                    entry["start_line"] = start_line
                    entry["end_line"] = end_line
                    line_range_valid = True
                else:
                    entry["validation_error"] = "location_not_found"
            else:
                entry["validation_error"] = "no_line_range_or_snippet"

        if not line_range_valid:
            if not entry["validation_error"]:
                entry["validation_error"] = "invalid_line_range"
            if snippet or location or had_line_range:
                # Soft-validate: file exists but exact snippet/lines not matched.
                entry["valid"] = True
                entry["validation_level"] = "soft"
                enriched.append(entry)
                if criterion_id:
                    valid_map.setdefault(criterion_id, []).append(entry)
                continue
            enriched.append(entry)
            continue

        entry["snippet_hash"] = _hash_snippet(snippet_text)
        entry["snippet_preview"] = snippet_text[:200]
        entry["valid"] = True
        entry["validation_error"] = ""
        enriched.append(entry)

        if criterion_id:
            valid_map.setdefault(criterion_id, []).append(entry)

    return enriched, valid_map


def _sanitize_text_for_postgres(text: str) -> str:
    if not text:
        return ""
    sanitized = text.replace("\x00", "")
    return sanitized.encode("utf-8", errors="replace").decode("utf-8")


def _serialize_tool_result(result: Any) -> str:
    if isinstance(result, str):
        return _sanitize_text_for_postgres(result)
    try:
        return _sanitize_text_for_postgres(json.dumps(result, ensure_ascii=False, sort_keys=True))
    except TypeError:
        return _sanitize_text_for_postgres(str(result))


def _estimate_message_tokens(messages: list[dict[str, Any]]) -> int:
    total_chars = 0
    for message in messages:
        try:
            total_chars += len(json.dumps(message, ensure_ascii=False))
        except TypeError:
            total_chars += len(str(message))
    return max(0, total_chars // 4)


def _is_assistant_tool_call_message(message: dict[str, Any]) -> bool:
    if not isinstance(message, dict):
        return False
    if message.get("role") == "assistant" and message.get("tool_calls"):
        return True
    if message.get("type") == "function_call":
        return True
    if message.get("role") == "assistant" and isinstance(message.get("content"), list):
        for item in message.get("content", []):
            if isinstance(item, dict) and item.get("type") == "tool_use":
                return True
    if message.get("role") == "model" and isinstance(message.get("parts"), list):
        for part in message.get("parts", []):
            if isinstance(part, dict) and part.get("functionCall"):
                return True
    return False


def _is_tool_result_message(message: dict[str, Any]) -> bool:
    if not isinstance(message, dict):
        return False
    if message.get("role") == "tool":
        return True
    if message.get("type") == "function_call_output":
        return True
    if message.get("role") == "user" and isinstance(message.get("content"), list):
        for item in message.get("content", []):
            if isinstance(item, dict) and item.get("type") == "tool_result":
                return True
    if message.get("role") == "user" and isinstance(message.get("parts"), list):
        for part in message.get("parts", []):
            if isinstance(part, dict) and part.get("functionResponse"):
                return True
    return False


def _drop_orphan_tool_messages(messages: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], int]:
    cleaned: list[dict[str, Any]] = []
    known_call_ids: set[str] = set()
    removed = 0

    for message in messages:
        if not isinstance(message, dict):
            cleaned.append(message)
            continue

        if message.get("role") == "assistant" and isinstance(message.get("tool_calls"), list):
            for call in message.get("tool_calls", []):
                if not isinstance(call, dict):
                    continue
                call_id = call.get("id")
                if isinstance(call_id, str) and call_id:
                    known_call_ids.add(call_id)
            cleaned.append(message)
            continue

        if message.get("type") == "function_call":
            call_id = message.get("call_id")
            if isinstance(call_id, str) and call_id:
                known_call_ids.add(call_id)
            cleaned.append(message)
            continue

        if message.get("role") == "tool":
            tool_call_id = message.get("tool_call_id")
            if isinstance(tool_call_id, str) and tool_call_id and tool_call_id not in known_call_ids:
                removed += 1
                continue
            cleaned.append(message)
            continue

        if message.get("type") == "function_call_output":
            call_id = message.get("call_id")
            if isinstance(call_id, str) and call_id and call_id not in known_call_ids:
                removed += 1
                continue
            cleaned.append(message)
            continue

        cleaned.append(message)

    return cleaned, removed


def _find_oldest_tool_block(messages: list[dict[str, Any]]) -> tuple[int, int] | None:
    idx = 2
    while idx < len(messages):
        message = messages[idx]
        if _is_assistant_tool_call_message(message):
            end = idx + 1
            while end < len(messages) and _is_tool_result_message(messages[end]):
                end += 1
            return idx, end
        idx += 1
    return None


def _serialize_message_block_for_summary(block: list[dict[str, Any]]) -> str:
    chunks: list[str] = []
    for index, message in enumerate(block, start=1):
        serialized = _serialize_tool_result(message)
        chunks.append(f"[{index}] {serialized}")
    return "\n\n".join(chunks)


def _truncate_summary_source(text: str, limit: int) -> str:
    if limit <= 0 or len(text) <= limit:
        return text
    head_size = max(1, int(limit * 0.65))
    tail_size = max(1, limit - head_size)
    return (
        f"{text[:head_size]}\n\n"
        "... [context block truncated for compression] ...\n\n"
        f"{text[-tail_size:]}"
    )


def _extract_text_content(content: Any) -> str:
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    parts: list[str] = []
    for item in content:
        if not isinstance(item, dict):
            continue
        text_value = item.get("text")
        if isinstance(text_value, str) and text_value.strip():
            parts.append(text_value.strip())
            continue
        if item.get("type") == "output_text":
            output_text = item.get("text")
            if isinstance(output_text, str) and output_text.strip():
                parts.append(output_text.strip())
    return "\n".join(parts).strip()


def _context_summary_insert_index(messages: list[dict[str, Any]]) -> int:
    idx = 2
    while idx < len(messages):
        message = messages[idx]
        if (
            isinstance(message, dict)
            and message.get("role") == "assistant"
            and isinstance(message.get("content"), str)
            and message["content"].startswith("CONTEXT_BUDGET_SUMMARY")
        ):
            idx += 1
            continue
        break
    return idx


def _build_context_budget_summary_message(
    *,
    phase_label: str,
    artifact_id: str,
    payload_hash: str,
    payload_chars: int,
    source_tokens: int,
    summary_text: str,
) -> dict[str, str]:
    summary_tokens = max(1, len(summary_text) // 4)
    return {
        "role": "assistant",
        "content": (
            "CONTEXT_BUDGET_SUMMARY\n"
            f"phase: {phase_label}\n"
            f"artifact_id: {artifact_id}\n"
            f"sha256: {payload_hash}\n"
            f"source_chars: {payload_chars}\n"
            f"source_tokens_est: {source_tokens}\n"
            f"summary_tokens_est: {summary_tokens}\n"
            "summary:\n"
            f"{summary_text}"
        ),
    }


async def _summarize_pruned_block_with_llm(
    *,
    client: AIClient,
    model_name: str,
    provider: str,
    endpoint: str,
    headers: dict[str, str],
    source_payload: str,
) -> str | None:
    source_chars = len(source_payload)
    if source_chars == 0:
        return None

    max_summary_chars = max(80, source_chars // CONTEXT_BUDGET_COMPRESSION_RATIO)
    max_summary_tokens = max(24, min(CONTEXT_BUDGET_SUMMARY_MAX_TOKENS, max_summary_chars // 4))
    source_for_prompt = _truncate_summary_source(
        source_payload, CONTEXT_BUDGET_SUMMARY_INPUT_CHAR_LIMIT
    )
    messages = [
        {
            "role": "system",
            "content": (
                "Ты сжимаешь историю вызовов инструментов для File-Finder. "
                "Сохраняй только факты, которые помогут продолжить проверку задачи. "
                "Не добавляй новые факты и не меняй значения."
            ),
        },
        {
            "role": "user",
            "content": (
                f"Сожми блок минимум в {CONTEXT_BUDGET_COMPRESSION_RATIO} раз.\n"
                f"Лимит ответа: не более {max_summary_chars} символов.\n"
                "Формат: короткие буллеты. Без вступлений.\n"
                "Сохрани: проверенные файлы/коммиты/ветки, найденные проблемы, недостающий контекст.\n\n"
                "BLOCK:\n"
                f"{source_for_prompt}"
            ),
        },
    ]

    use_responses_api = client.is_responses_api_model(model_name)
    if provider == "google":
        payload = client._build_google_payload(messages, max_summary_tokens)
        generation_config = payload.get("generationConfig")
        if isinstance(generation_config, dict):
            generation_config["temperature"] = 0
    elif provider == "anthropic":
        payload = client._build_anthropic_payload(model_name, messages, max_summary_tokens)
        payload["temperature"] = 0
    elif use_responses_api:
        payload = client._build_responses_api_payload(
            model_name=model_name,
            messages=messages,
            tools=[],
            max_tokens=max_summary_tokens,
            stream=False,
        )
    else:
        max_token_field = client._openai_max_token_field(model_name)
        payload = {
            "model": model_name,
            "messages": messages,
            max_token_field: max_summary_tokens,
            "temperature": 0,
        }

    try:
        timeout = httpx.Timeout(120.0)
        async with httpx.AsyncClient(timeout=timeout) as http_client:
            response = await http_client.post(endpoint, json=payload, headers=headers)
        if response.status_code >= 400:
            print(
                "[FILE-FINDER][BUDGET] "
                f"summary_failed status={response.status_code} body={response.text[:200]}",
                flush=True,
            )
            return None
        response_data = response.json()
    except Exception as exc:
        print(
            f"[FILE-FINDER][BUDGET] summary_request_failed error={type(exc).__name__}: {exc}",
            flush=True,
        )
        return None

    try:
        if provider == "google":
            summary = AIClient._extract_google_answer(response_data)
        elif provider == "anthropic":
            summary = AIClient._extract_anthropic_answer(response_data)
        elif use_responses_api:
            summary = AIClient._extract_response_answer(response_data)
        else:
            choice = (response_data.get("choices") or [{}])[0]
            message = choice.get("message") or {}
            summary = _extract_text_content(message.get("content"))
    except Exception as exc:
        print(
            f"[FILE-FINDER][BUDGET] summary_parse_failed error={type(exc).__name__}: {exc}",
            flush=True,
        )
        return None

    summary = (summary or "").strip()
    if not summary:
        return None
    if len(summary) > max_summary_chars:
        summary = summary[:max_summary_chars].rstrip() + "\n... [compressed]"
    return summary


async def _prune_messages_for_budget(
    *,
    db: AsyncSession,
    job: FileFinderJob,
    client: AIClient,
    model_name: str,
    provider: str,
    endpoint: str,
    headers: dict[str, str],
    phase_label: str,
    iteration: int,
    messages: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], int, int]:
    if len(messages) <= 2:
        return messages, 0, 0
    max_input_tokens = MESSAGE_BUDGET_EST_TOKENS - MESSAGE_BUDGET_RESERVE_TOKENS
    if max_input_tokens <= 0:
        return messages, 0, 0

    working = list(messages)
    removed_blocks = 0
    summarized_blocks = 0

    while _estimate_message_tokens(working) > max_input_tokens and len(working) > 2:
        block_range = _find_oldest_tool_block(working)
        if not block_range:
            del working[2]
            removed_blocks += 1
            continue

        start_idx, end_idx = block_range
        block_messages = working[start_idx:end_idx]
        source_tokens = _estimate_message_tokens(block_messages)
        source_payload = _serialize_message_block_for_summary(block_messages)
        summary_text = await _summarize_pruned_block_with_llm(
            client=client,
            model_name=model_name,
            provider=provider,
            endpoint=endpoint,
            headers=headers,
            source_payload=source_payload,
        )

        del working[start_idx:end_idx]
        removed_blocks += 1

        if not summary_text:
            continue

        artifact_id, payload_hash, payload_chars = await _persist_context_artifact(
            db,
            job=job,
            phase_label=f"{phase_label}_budget",
            iteration=iteration,
            tool_name="context_budget_pruned_block",
            payload_text=source_payload,
            summary_text=summary_text,
        )
        summary_message = _build_context_budget_summary_message(
            phase_label=phase_label,
            artifact_id=artifact_id,
            payload_hash=payload_hash,
            payload_chars=payload_chars,
            source_tokens=source_tokens,
            summary_text=summary_text,
        )
        insert_index = _context_summary_insert_index(working)
        working.insert(insert_index, summary_message)
        summarized_blocks += 1

    working, orphan_removed = _drop_orphan_tool_messages(working)
    removed_blocks += orphan_removed
    return working, removed_blocks, summarized_blocks


def _build_tool_result_summary(tool_name: str, payload_text: str) -> str:
    compact = payload_text.strip()
    if not compact:
        return f"{tool_name}: empty result"
    if len(compact) <= TOOL_RESULT_SUMMARY_CHAR_LIMIT:
        return compact
    return compact[:TOOL_RESULT_SUMMARY_CHAR_LIMIT] + "\n... [summary truncated]"


async def _persist_context_artifact(
    db: AsyncSession,
    *,
    job: FileFinderJob,
    phase_label: str,
    iteration: int,
    tool_name: str,
    payload_text: str,
    summary_text: str,
) -> tuple[str, str, int]:
    clean_payload_text = _sanitize_text_for_postgres(payload_text)
    clean_summary_text = _sanitize_text_for_postgres(summary_text)
    payload_hash = hashlib.sha256(
        clean_payload_text.encode("utf-8", errors="replace")
    ).hexdigest()
    payload_chars = len(clean_payload_text)
    artifact = FileFinderContextArtifact(
        job_id=job.id,
        workspace_id=job.workspace_id,
        phase_label=phase_label,
        iteration=iteration,
        tool_name=tool_name,
        payload_sha256=payload_hash,
        payload_text=clean_payload_text,
        payload_chars=payload_chars,
        summary_text=clean_summary_text,
    )
    db.add(artifact)
    await db.flush()
    return str(artifact.id), payload_hash, payload_chars


async def _compact_tool_result_for_prompt(
    db: AsyncSession,
    *,
    job: FileFinderJob,
    phase_label: str,
    iteration: int,
    tool_name: str,
    result: Any,
) -> tuple[str, bool]:
    payload_text = _serialize_tool_result(result)
    if len(payload_text) <= TOOL_RESULT_INLINE_CHAR_LIMIT:
        return payload_text, False

    summary_text = _build_tool_result_summary(tool_name, payload_text)
    artifact_id, payload_hash, payload_chars = await _persist_context_artifact(
        db,
        job=job,
        phase_label=phase_label,
        iteration=iteration,
        tool_name=tool_name,
        payload_text=payload_text,
        summary_text=summary_text,
    )
    compact_reference = (
        "TOOL_RESULT_COMPACT\n"
        f"tool: {tool_name}\n"
        f"artifact_id: {artifact_id}\n"
        f"sha256: {payload_hash}\n"
        f"chars: {payload_chars}\n"
        "summary:\n"
        f"{summary_text}"
    )
    return compact_reference, True


async def _run_file_finder_phase(
    *,
    db: AsyncSession,
    job: FileFinderJob,
    workspace_id: str,
    client: AIClient,
    model_name: str,
    provider: str,
    endpoint: str,
    headers: dict,
    system_prompt: str,
    user_prompt: str,
    criteria_override: list[dict[str, str]] | None = None,
    tools: list[dict],
    completion_tool_name: str,
    completion_types: set[str],
    phase_label: str,
    tool_limit: int | None = None,
) -> tuple[dict | None, bool]:
    allowed_tool_names = {
        tool.get("function", {}).get("name", "") for tool in tools if tool.get("function")
    }
    print(f"[FILE-FINDER] Phase start: {phase_label}", flush=True)
    messages = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_prompt},
    ]

    completion_result: dict | None = None
    iteration = 0
    tool_iterations = 0
    limit_exceeded = False
    rate_limited = False
    artifacts_created = 0
    pruned_message_blocks = 0
    summarized_message_blocks = 0
    tool_limit_value = tool_limit or MAX_TOOL_ITERATIONS
    max_loop_iterations = tool_limit_value + 50

    while iteration < max_loop_iterations:
        iteration += 1
        print(
            f"[FILE-FINDER] Iteration {iteration}, tool_calls={tool_iterations}/{tool_limit_value}",
            flush=True,
        )

        if tool_iterations >= tool_limit_value and not limit_exceeded:
            limit_exceeded = True
            print("[FILE-FINDER] Tool limit exceeded, switching to soft limit mode", flush=True)
            messages.append({
                "role": "user",
                "content": (
                    "ВНИМАНИЕ: Лимит использования инструментов превышен. "
                    f"Теперь доступен только инструмент {completion_tool_name}. "
                    f"Пожалуйста, вызови {completion_tool_name} с текущими результатами."
                ),
            })

        messages, removed_blocks, summarized_blocks = await _prune_messages_for_budget(
            db=db,
            job=job,
            client=client,
            model_name=model_name,
            provider=provider,
            endpoint=endpoint,
            headers=headers,
            phase_label=phase_label,
            iteration=iteration,
            messages=messages,
        )
        if removed_blocks or summarized_blocks:
            pruned_message_blocks += removed_blocks
            summarized_message_blocks += summarized_blocks
            print(
                "[FILE-FINDER][BUDGET] "
                f"phase={phase_label} removed_blocks={removed_blocks} "
                f"total_removed={pruned_message_blocks} "
                f"summarized_blocks={summarized_blocks} "
                f"total_summarized={summarized_message_blocks} "
                f"est_tokens={_estimate_message_tokens(messages)}",
                flush=True,
            )

        use_responses_api = client.is_responses_api_model(model_name)
        payload = client.build_tools_payload(
            model_name=model_name,
            provider=provider,
            messages=messages,
            tools=tools,
            max_tokens=16132,
            stream=False,
        )
        if provider == "google":
            generation_config = payload.get("generationConfig")
            if isinstance(generation_config, dict):
                generation_config["temperature"] = 0
        elif provider == "anthropic":
            payload["temperature"] = 0
        elif not use_responses_api:
            payload["temperature"] = 0

        timeout = httpx.Timeout(300.0)
        async with httpx.AsyncClient(timeout=timeout) as http_client:
            last_error: Exception | None = None
            for attempt in range(1, LLM_MAX_REQUEST_ATTEMPTS + 1):
                try:
                    http_response = await http_client.post(
                        endpoint, json=payload, headers=headers
                    )
                    if http_response.status_code in (502, 503, 504) and attempt < LLM_MAX_REQUEST_ATTEMPTS:
                        print(
                            f"[FILE-FINDER] LLM temporary error {http_response.status_code} "
                            f"(attempt {attempt}/{LLM_MAX_REQUEST_ATTEMPTS}), retrying...",
                            flush=True,
                        )
                        await asyncio.sleep(min(2 ** (attempt - 1), 8))
                        continue
                    break
                except httpx.RequestError as exc:
                    last_error = exc
                    if attempt >= LLM_MAX_REQUEST_ATTEMPTS:
                        raise
                    print(
                        f"[FILE-FINDER] LLM request failed ({type(exc).__name__}) "
                        f"(attempt {attempt}/{LLM_MAX_REQUEST_ATTEMPTS}), retrying...",
                        flush=True,
                    )
                    await asyncio.sleep(min(2 ** (attempt - 1), 8))
            else:
                raise last_error or RuntimeError("LLM request failed")

            if http_response.status_code == 429:
                rate_limited = True
                now = datetime.now(timezone.utc)
                job.status = "failed"
                job.error_message = "Мы превысили rate limit, попробуй обычным способом"
                job.result = {
                    "files_found": [],
                    "reasoning": job.error_message,
                    "confidence": 0,
                    "passed": False,
                }
                job.completed_at = now
                job.updated_at = now
                await db.commit()
                print("[FILE-FINDER] Rate limit exceeded", flush=True)
                break

            if http_response.status_code >= 400:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail=f"LLM provider error: {http_response.text[:500]}",
                )

            response = http_response.json()

        tool_calls = []
        assistant_content = ""
        reasoning_content = ""

        if provider == "openai" or provider == "deepseek":
            choice = response.get("choices", [{}])[0]
            message = choice.get("message", {})
            assistant_content = message.get("content", "") or ""
            tool_calls = message.get("tool_calls", [])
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

        if not tool_calls:
            assistant_message = {"role": "assistant", "content": assistant_content}
            if provider == "deepseek":
                assistant_message["reasoning_content"] = reasoning_content
            messages.append(assistant_message)

            if limit_exceeded:
                print(
                    "[FILE-FINDER] Agent finished with text response after limit (treating as failure)",
                    flush=True,
                )
                if "files_selection" in completion_types:
                    completion_result = {
                        "type": "files_selection",
                        "files": [],
                        "reasoning": assistant_content[:1000]
                        if assistant_content
                        else "Агент не смог определить файлы",
                    }
                else:
                    completion_result = {
                        "type": "completion",
                        "files_found": [],
                        "reasoning": assistant_content[:1000]
                        if assistant_content
                        else "Агент не смог определить файлы",
                        "confidence": 0,
                    }
            else:
                print("[FILE-FINDER] Agent finished without tool calls", flush=True)
            break

        batch_tool_calls = []
        completion_found = False

        for tool_call in tool_calls:
            func = tool_call.get("function", {})
            tool_name = func.get("name", "")
            try:
                tool_args = json.loads(func.get("arguments", "{}"))
            except json.JSONDecodeError:
                tool_args = {}
            if criteria_override and tool_name == "submit_files_for_verification":
                if not isinstance(tool_args, dict):
                    tool_args = {}
                else:
                    tool_args = dict(tool_args)
                tool_args["criteria"] = criteria_override

            if tool_name not in allowed_tool_names:
                print(
                    f"[FILE-FINDER] Tool not allowed in {phase_label}: {tool_name}",
                    flush=True,
                )
                result = (
                    f"Инструмент '{tool_name}' недоступен в этой фазе. "
                    f"Используй только разрешённые инструменты и заверши фазу "
                    f"через {completion_tool_name}."
                )
            else:
                result = None

            print(f"[FILE-FINDER] Executing tool: {tool_name}", flush=True)

            tool_log = job.tool_log or []
            tool_log.append({
                "tool": tool_name,
                "args": tool_args,
                "status": "running",
                "timestamp": datetime.now(timezone.utc).isoformat(),
            })
            if len(tool_log) > MAX_TOOL_LOG_SIZE:
                tool_log = tool_log[-MAX_TOOL_LOG_SIZE:]
            job.tool_log = tool_log
            flag_modified(job, "tool_log")
            job.updated_at = datetime.now(timezone.utc)
            await db.commit()

            if limit_exceeded and tool_name != completion_tool_name:
                result = (
                    "Превышен лимит инструментов. Пора генерировать финальный ответ. "
                    f"Вызови {completion_tool_name} с текущими результатами."
                )
                print(f"[FILE-FINDER] Soft limit: blocked {tool_name}", flush=True)
            elif result is None:
                result = await _execute_tool(db, workspace_id, job, tool_name, tool_args)

            tool_log[-1]["status"] = "completed"
            job.tool_log = tool_log
            flag_modified(job, "tool_log")
            job.updated_at = datetime.now(timezone.utc)
            await db.commit()

            if isinstance(result, dict) and result.get("type") in completion_types:
                completion_result = result
                completion_found = True
                print(
                    f"[FILE-FINDER] Completion tool called ({tool_name})",
                    flush=True,
                )
                break

            if isinstance(result, str) and "rate_limited" in result:
                job.status = "failed"
                job.error_message = "Мы превысили rate limit, попробуй обычным способом"
                job.completed_at = datetime.now(timezone.utc)
                job.updated_at = datetime.now(timezone.utc)
                await db.commit()
                return None, True

            if tool_name != completion_tool_name:
                tool_iterations += 1

            compact_result, artifact_created = await _compact_tool_result_for_prompt(
                db,
                job=job,
                phase_label=phase_label,
                iteration=iteration,
                tool_name=tool_name,
                result=result,
            )
            if artifact_created:
                artifacts_created += 1

            batch_tool_calls.append({
                "id": tool_call.get("id", f"call_{iteration}"),
                "name": tool_name,
                "args": tool_args,
                "result": compact_result,
            })

        if batch_tool_calls:
            tool_result_messages = client.build_batch_tool_result_messages(
                provider,
                batch_tool_calls,
                reasoning_content=reasoning_content if provider == "deepseek" else None,
                use_responses_api=use_responses_api,
            )
            messages.extend(tool_result_messages)
            reasoning_content = ""

        if completion_found:
            break

    print(
        "[FILE-FINDER] Phase end: "
        f"{phase_label}, artifacts={artifacts_created}, "
        f"pruned_blocks={pruned_message_blocks}, summarized_blocks={summarized_message_blocks}",
        flush=True,
    )
    return completion_result, rate_limited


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

        task = None
        cached_criteria: list[dict[str, str]] = []
        if job.task_id:
            task = await db.get(Task, job.task_id)
            if task and isinstance(task.file_finder_criteria, list):
                cached_criteria = _normalize_criteria(task.file_finder_criteria)

        user_prompt = ""
        task_updated = False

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
            if client.is_responses_api_model(model_name):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=(
                        "Для File-Finder модели codex временно не поддерживаются. "
                        "Выберите другую AI модель в настройках workspace."
                    ),
                )

            print(
                f"[FILE-FINDER] Starting job {job_id}, model={model_name}, assignee={job.assignee_git_username}",
                flush=True,
            )

            criteria_override = cached_criteria if cached_criteria else None
            phase1_profile = _compute_phase1_profile(
                job.task_description,
                criteria_override,
            )
            phase1_files_limit = phase1_profile["files_limit"]
            phase1_retries_limit = phase1_profile["retries_limit"]
            print(
                "[FILE-FINDER] Phase1 profile: "
                f"score={phase1_profile['score']} files_limit={phase1_files_limit} "
                f"retries_limit={phase1_retries_limit} markers={phase1_profile['marker_hits']} "
                f"criteria={phase1_profile['criteria_count']}",
                flush=True,
            )
            phase1_user_prompt = _build_phase1_user_prompt(
                job.task_description,
                criteria_override,
            )
            phase1_system_prompt = _build_phase1_system_prompt(
                job.assignee_git_username,
                bool(criteria_override),
                phase1_files_limit=phase1_files_limit,
            )

            phase1_result, rate_limited = await _run_file_finder_phase(
                db=db,
                job=job,
                workspace_id=workspace_id,
                client=client,
                model_name=model_name,
                provider=provider,
                endpoint=endpoint,
                headers=headers,
                system_prompt=phase1_system_prompt,
                user_prompt=phase1_user_prompt,
                criteria_override=criteria_override,
                tools=PHASE1_TOOLS,
                completion_tool_name="submit_files_for_verification",
                completion_types={"files_selection"},
                phase_label="phase1",
            )

            if rate_limited:
                return

            selected_files = _normalize_phase1_files(
                phase1_result.get("files", []) if phase1_result else [],
                limit=phase1_files_limit,
            )
            selected_commits = _normalize_phase1_commits(
                phase1_result.get("commits", []) if phase1_result else [],
                limit=phase1_files_limit,
            )
            phase1_reasoning = phase1_result.get("reasoning", "") if phase1_result else ""
            criteria_list = _normalize_criteria(
                phase1_result.get("criteria", []) if phase1_result else []
            )
            if cached_criteria:
                criteria_list = cached_criteria
            elif criteria_list:
                if not task and job.task_id:
                    task = await db.get(Task, job.task_id)
                if task:
                    task.file_finder_criteria = criteria_list
                    flag_modified(task, "file_finder_criteria")
                    task.updated_at = datetime.now(timezone.utc)
                    await db.commit()

            completion_result: dict | None = None
            final_user_prompt = phase1_user_prompt
            rate_limited = False

            if not phase1_result:
                print("[FILE-FINDER] Phase1 did not return completion", flush=True)
                completion_result = {
                    "type": "completion",
                    "files_found": [],
                    "reasoning": "Агент не завершил фазу 1 и не передал список файлов",
                    "confidence": 0,
                }
            elif not selected_files and not selected_commits:
                print("[FILE-FINDER] Phase1 returned no files or commits", flush=True)
                completion_result = {
                    "type": "completion",
                    "files_found": [],
                    "reasoning": phase1_reasoning or "Файлы для проверки не найдены",
                    "confidence": 0,
                }
            else:
                retry_attempts = 0
                merged_files = selected_files
                merged_commits = selected_commits

                while True:
                    job.agent_state = _build_phase2_agent_state(
                        criteria_list, merged_files, merged_commits
                    )
                    flag_modified(job, "agent_state")
                    job.updated_at = datetime.now(timezone.utc)
                    await db.commit()

                    phase2_user_prompt = _build_phase2_user_prompt(
                        job.task_description, merged_files, merged_commits, criteria_list
                    )
                    final_user_prompt = phase2_user_prompt
                    phase2_system_prompt = _build_phase2_system_prompt(job.assignee_git_username)

                    completion_result, rate_limited = await _run_file_finder_phase(
                        db=db,
                        job=job,
                        workspace_id=workspace_id,
                        client=client,
                        model_name=model_name,
                        provider=provider,
                        endpoint=endpoint,
                        headers=headers,
                        system_prompt=phase2_system_prompt,
                        user_prompt=phase2_user_prompt,
                        tools=PHASE2_TOOLS,
                        completion_tool_name="verify_completion",
                        completion_types={"completion", "phase1_retry"},
                        phase_label="phase2",
                        tool_limit=MAX_PHASE2_TOOL_ITERATIONS,
                    )

                    if rate_limited:
                        return

                    if not completion_result or completion_result.get("type") != "phase1_retry":
                        break

                    if retry_attempts >= phase1_retries_limit:
                        completion_result = {
                            "type": "completion",
                            "files_found": [],
                            "reasoning": (
                                completion_result.get("reasoning", "")
                                or "Требуется повтор фазы 1, но лимит повторов исчерпан"
                            ),
                            "confidence": 0,
                        }
                        break

                    retry_attempts += 1
                    print(
                        f"[FILE-FINDER] Starting phase1 retry (attempt {retry_attempts}/{phase1_retries_limit})",
                        flush=True,
                    )
                    retry_reasoning = completion_result.get("reasoning", "")
                    missing_context = completion_result.get("missing_context", "")
                    files_checked = completion_result.get("files_checked", [])
                    commits_checked = completion_result.get("commits_checked", [])

                    retry_prompt = _build_phase1_retry_user_prompt(
                        job.task_description,
                        retry_reasoning,
                        missing_context,
                        files_checked,
                        commits_checked,
                        criteria_list,
                        phase1_files_limit=phase1_files_limit,
                    )

                    phase1_result, rate_limited = await _run_file_finder_phase(
                        db=db,
                        job=job,
                        workspace_id=workspace_id,
                        client=client,
                        model_name=model_name,
                        provider=provider,
                        endpoint=endpoint,
                        headers=headers,
                        system_prompt=phase1_system_prompt,
                        user_prompt=retry_prompt,
                        criteria_override=criteria_override,
                        tools=PHASE1_TOOLS,
                        completion_tool_name="submit_files_for_verification",
                        completion_types={"files_selection"},
                        phase_label="phase1_retry",
                    )

                    if rate_limited:
                        return

                    if not phase1_result:
                        print("[FILE-FINDER] Phase1 retry did not return completion", flush=True)
                        completion_result = {
                            "type": "completion",
                            "files_found": [],
                            "reasoning": "Повторная фаза 1 не завершилась",
                            "confidence": 0,
                        }
                        break

                    retry_files = _normalize_phase1_files(
                        phase1_result.get("files", []),
                        limit=phase1_files_limit,
                    )
                    retry_commits = _normalize_phase1_commits(
                        phase1_result.get("commits", []),
                        limit=phase1_files_limit,
                    )
                    retry_criteria = _normalize_criteria(phase1_result.get("criteria", []))
                    if retry_criteria:
                        criteria_list = _normalize_criteria(criteria_list + retry_criteria)
                        if not cached_criteria:
                            if not task and job.task_id:
                                task = await db.get(Task, job.task_id)
                            if task:
                                task.file_finder_criteria = criteria_list
                                flag_modified(task, "file_finder_criteria")
                                task.updated_at = datetime.now(timezone.utc)
                                await db.commit()
                    if not retry_files and not retry_commits:
                        print(
                            "[FILE-FINDER] Phase1 retry returned no files or commits",
                            flush=True,
                        )
                        completion_result = {
                            "type": "completion",
                            "files_found": [],
                            "reasoning": phase1_result.get("reasoning", "") or "Дополнительные файлы не найдены",
                            "confidence": 0,
                        }
                        break

                    merged_files = _normalize_phase1_files(
                        merged_files + retry_files,
                        limit=phase1_files_limit,
                    )
                    merged_commits = _normalize_phase1_commits(
                        merged_commits + retry_commits,
                        limit=phase1_files_limit,
                    )

            user_prompt = final_user_prompt

            # Process completion result
            if rate_limited:
                now = job.completed_at or datetime.now(timezone.utc)
            else:
                now = datetime.now(timezone.utc)

                if completion_result:
                    confidence = completion_result.get("confidence", 0)
                    files_found = completion_result.get("files_found", [])
                    commits_checked = _normalize_phase1_commits(
                        completion_result.get("commits_checked", []),
                        limit=phase1_files_limit,
                    )
                    reasoning = completion_result.get("reasoning", "")
                    agent_state = job.agent_state if isinstance(job.agent_state, dict) else {}
                    criteria_state = agent_state.get("criteria_state")
                    if isinstance(criteria_state, dict) and criteria_state:
                        criteria_results = _build_criteria_results_from_state(
                            criteria_list, criteria_state
                        )
                    else:
                        criteria_results = completion_result.get("criteria_results", [])
                    criteria_results = _normalize_criteria_results(criteria_results)

                    raw_evidence_input = completion_result.get("evidence", [])
                    ledger = agent_state.get("evidence_ledger")
                    if isinstance(ledger, dict) and ledger:
                        ledger_values = list(ledger.values())
                        if raw_evidence_input:
                            raw_evidence_input = _merge_evidence(
                                ledger_values,
                                raw_evidence_input if isinstance(raw_evidence_input, list) else [],
                            )
                        else:
                            raw_evidence_input = ledger_values
                    if _allowlist_active(job) and isinstance(raw_evidence_input, list):
                        filtered_evidence: list[dict[str, Any]] = []
                        for item in raw_evidence_input:
                            if not isinstance(item, dict):
                                continue
                            repo = (item.get("repo") or "").strip()
                            file_path = _normalize_allowlist_path(repo, item.get("file_path") or "")
                            branch = (item.get("branch") or "main").strip()
                            commit_sha = (item.get("commit_sha") or "").strip()
                            if commit_sha:
                                if _is_allowed_commit(job, repo, commit_sha):
                                    cleaned = dict(item)
                                    cleaned["file_path"] = file_path
                                    filtered_evidence.append(cleaned)
                            else:
                                if _is_allowed_file(job, repo, file_path, branch):
                                    cleaned = dict(item)
                                    cleaned["file_path"] = file_path
                                    filtered_evidence.append(cleaned)
                        raw_evidence_input = filtered_evidence
                    raw_evidence = _normalize_evidence(
                        raw_evidence_input if isinstance(raw_evidence_input, list) else []
                    )
                    evidence_mentions: dict[str, list[dict[str, Any]]] = {}
                    for item in raw_evidence:
                        cid = item.get("criterion_id") or ""
                        if cid:
                            evidence_mentions.setdefault(cid, []).append(item)
                    default_branch = task.branch if task and task.branch else None
                    evidence, evidence_map = await _validate_and_enrich_evidence(
                        db, workspace_id, raw_evidence, default_branch=default_branch
                    )
                    soft_validated = sorted(
                        {
                            item.get("criterion_id")
                            for item in evidence
                            if item.get("validation_level") == "soft" and item.get("criterion_id")
                        }
                    )

                    criteria_ok = True
                    missing_evidence: list[str] = []
                    failed_required: list[str] = []
                    unverified_required: list[str] = []
                    if not evidence_map:
                        evidence_map = {}

                    if criteria_list:
                        existing = {item["id"]: item for item in criteria_results if item.get("id")}
                        for item in criteria_list:
                            cid = item.get("id", "")
                            if not cid:
                                continue
                            existing_item = existing.get(cid)
                            if existing_item:
                                if not existing_item.get("text"):
                                    existing_item["text"] = item.get("text", "")
                                if existing_item.get("requirement") not in ("must", "optional"):
                                    existing_item["requirement"] = item.get("requirement", "must")
                                continue
                            criteria_results.append(
                                {
                                    "id": cid,
                                    "requirement": item.get("requirement", "must"),
                                    "text": item.get("text", ""),
                                    "status": "fail",
                                }
                            )

                    if evidence_map:
                        for item in criteria_results:
                            cid = item.get("id", "")
                            if cid and evidence_map.get(cid) and item.get("status") != "pass":
                                item["status"] = "pass"

                    if not criteria_results:
                        criteria_ok = False
                    else:
                        for item in criteria_results:
                            cid = item.get("id", "")
                            has_any_evidence = bool(evidence_mentions.get(cid))
                            has_valid_evidence = bool(evidence_map.get(cid))
                            if cid and not has_any_evidence:
                                item["status"] = "fail"
                            if item.get("requirement") != "must":
                                continue
                            if item.get("status") != "pass":
                                if cid:
                                    failed_required.append(cid)
                            if not has_any_evidence:
                                if cid:
                                    missing_evidence.append(cid)
                            elif not has_valid_evidence:
                                if cid:
                                    unverified_required.append(cid)
                        if failed_required or missing_evidence:
                            criteria_ok = False

                    if not criteria_ok:
                        issues: list[str] = []
                        if failed_required:
                            issues.append(
                                "Не выполнены обязательные критерии: " + ", ".join(failed_required)
                            )
                        if missing_evidence:
                            issues.append(
                                "Нет доказательств по критериям: " + ", ".join(missing_evidence)
                            )
                        if unverified_required:
                            issues.append(
                                "Не удалось автоматически валидировать доказательства по критериям: "
                                + ", ".join(unverified_required)
                            )
                        if issues:
                            reasoning = (reasoning + "\n\n" + "\n".join(issues)).strip()
                    if soft_validated:
                        note = (
                            "Доказательства подтверждены без точного совпадения сниппета по критериям: "
                            + ", ".join(soft_validated)
                        )
                        reasoning = (reasoning + "\n\n" + note).strip()

                    has_targets = bool(files_found) or bool(commits_checked)

                    if confidence >= CONFIDENCE_THRESHOLD and has_targets and criteria_ok:
                        job.status = "completed"
                        job.result = {
                            "files_found": files_found,
                            "commits_checked": commits_checked,
                            "reasoning": reasoning,
                            "confidence": confidence,
                            "criteria_results": criteria_results,
                            "evidence": evidence,
                            "passed": True,
                        }
                        print(f"[FILE-FINDER] Success! Files: {files_found}", flush=True)
                    else:
                        job.status = "completed"
                        job.result = {
                            "files_found": files_found,
                            "commits_checked": commits_checked,
                            "reasoning": reasoning,
                            "confidence": confidence,
                            "criteria_results": criteria_results,
                            "evidence": evidence,
                            "passed": False,
                        }
                        if not criteria_ok:
                            job.error_message = "Не пройдены критерии или отсутствуют доказательства"
                        else:
                            job.error_message = (
                                f"Не удалось найти соответствующие файлы (уверенность: {confidence}%)"
                            )
                        print(f"[FILE-FINDER] Failed: confidence={confidence}", flush=True)
                else:
                    # No completion_result after loop exhaustion - should not happen with soft limit
                    # but handle as a fallback
                    print(f"[FILE-FINDER] Loop exhausted without completion result", flush=True)
                    job.status = "failed"
                    job.error_message = "Агент не смог завершить поиск (нет завершения от модели)"

                job.completed_at = now
                job.updated_at = now
                await db.commit()

            # Update task.last_ai_verification_at for cooldown (regardless of result)
            if job.task_id:
                task = await db.get(Task, job.task_id)
                if task:
                    was_completed = task.status == "completed"
                    verification_history = (
                        list(task.verification_history) if task.verification_history else []
                    )
                    attempt_result: dict[str, Any] = {}
                    if isinstance(job.result, dict):
                        attempt_result = dict(job.result)
                    attempt_result.setdefault("passed", bool(job.result and job.result.get("passed")))
                    attempt_result.setdefault(
                        "confidence",
                        job.result.get("confidence", 0) if isinstance(job.result, dict) else 0,
                    )
                    if "feedback" not in attempt_result:
                        feedback = ""
                        if isinstance(job.result, dict):
                            feedback = job.result.get("reasoning") or job.result.get("feedback") or ""
                        if not feedback and job.error_message:
                            feedback = job.error_message
                        if feedback:
                            attempt_result["feedback"] = feedback
                    if job.error_message:
                        attempt_result.setdefault("error", job.error_message)

                    verification_history.append(
                        {
                            "timestamp": now.isoformat(),
                            "type": "file_finder",
                            "result": attempt_result,
                        }
                    )
                    task.verification_history = verification_history
                    task.ai_verification_context = user_prompt
                    task.ai_full_response = {
                        "type": "file_finder",
                        "result": job.result,
                        "error": job.error_message,
                    }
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
                        
                        # Trigger async task completion estimation in background.
                        if task.estimate_on_completion and task.started_at:
                            try:
                                from app.services.task_completion_estimation import (
                                    enqueue_task_completion_estimation,
                                    run_task_completion_estimation_job,
                                )

                                estimation_job, created = await enqueue_task_completion_estimation(
                                    db,
                                    task=task,
                                    workspace_id=workspace_id,
                                    requested_by_user_id=user_id,
                                    force=False,
                                    trigger_source="file_finder",
                                )
                                if estimation_job and created:
                                    asyncio.create_task(
                                        run_task_completion_estimation_job(
                                            str(estimation_job.id),
                                            workspace_id,
                                        )
                                    )
                            except Exception as e:
                                import logging
                                logging.getLogger(__name__).warning(
                                    f"Failed to enqueue task completion estimation for task {job.task_id}: {e}"
                                )
                    
                    await db.commit()
                    task_updated = True
                    print(f"[FILE-FINDER] Updated last_ai_verification_at for task {job.task_id}", flush=True)

                    if job.result and job.result.get("passed") and not was_completed:
                        try:
                            from app.services.task_notifications import (
                                notify_admins_task_completed,
                            )
                            await notify_admins_task_completed(
                                db=db,
                                workspace_id=workspace_id,
                                task_id=str(task.id),
                                task_title=task.title,
                                task_description=task.description,
                                completed_by_user_id=user_id,
                            )
                        except Exception as e:
                            import logging
                            logging.getLogger(__name__).warning(
                                f"Failed to notify admins about completion for task {job.task_id}: {e}"
                            )

        except Exception as exc:
            import traceback
            traceback.print_exc()
            await db.rollback()
            now = datetime.now(timezone.utc)
            job.status = "failed"
            exc_text = str(exc).strip()
            job.error_message = (
                f"{type(exc).__name__}: {exc_text}" if exc_text else type(exc).__name__
            )
            job.completed_at = now
            job.updated_at = now
            await db.commit()
            if not task_updated and job.task_id:
                task = await db.get(Task, job.task_id)
                if task:
                    verification_history = (
                        list(task.verification_history) if task.verification_history else []
                    )
                    attempt_result = {
                        "passed": False,
                        "confidence": 0,
                        "feedback": job.error_message,
                        "error": job.error_message,
                        "files_found": [],
                    }
                    verification_history.append(
                        {
                            "timestamp": now.isoformat(),
                            "type": "file_finder",
                            "result": attempt_result,
                        }
                    )
                    task.verification_history = verification_history
                    task.ai_verification_context = user_prompt
                    task.ai_full_response = {
                        "type": "file_finder",
                        "result": job.result,
                        "error": job.error_message,
                    }
                    task.last_ai_verification_at = now
                    if user_id:
                        task.last_ai_verification_by = user_id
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

    # Cleanup stale jobs (older than 1 hour in pending/processing status)
    STALE_THRESHOLD_HOURS = 1
    stale_cutoff = datetime.now(timezone.utc) - timedelta(hours=STALE_THRESHOLD_HOURS)
    stale_jobs_result = await db.execute(
        select(FileFinderJob).where(
            FileFinderJob.status.in_(["pending", "processing"]),
            FileFinderJob.updated_at < stale_cutoff
        )
    )
    for stale_job in stale_jobs_result.scalars():
        stale_job.status = "failed"
        stale_job.error_message = "Job timed out after 1 hour"
        stale_job.completed_at = datetime.now(timezone.utc)
        stale_job.updated_at = datetime.now(timezone.utc)
    await db.commit()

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

    # Temporary guard: file_finder does not support Responses API/codex flow yet.
    workspace_uuid = uuid.UUID(workspace_id)
    model_client = AIClient(db)
    model_name, _, _, _ = await model_client.get_provider_config(ACTION_KEY, workspace_uuid)
    if model_client.is_responses_api_model(model_name):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "Для File-Finder модели codex временно не поддерживаются. "
                "Выберите другую AI модель в настройках workspace."
            ),
        )

    job = FileFinderJob(
        task_id=task_uuid,
        workspace_id=workspace_uuid,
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
    user, jwt_payload = await _get_user_and_payload(db, token)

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

    # IDOR protection: verify workspace ownership
    token_workspace_id = jwt_payload.get("workspace_id")
    if not user.is_super_admin:
        if str(job.workspace_id) != token_workspace_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Access denied to this job"
            )

    result = None
    if job.result:
        result = FileFinderResult(
            files_found=job.result.get("files_found", []),
            commits_checked=job.result.get("commits_checked", []),
            criteria_results=job.result.get("criteria_results", []),
            evidence=job.result.get("evidence", []),
            passed=bool(job.result.get("passed")),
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


@router.post(
    "/check-active-file-finder",
    response_model=EdgeCheckActiveFileFinderResponse,
)
async def check_active_file_finder(
    payload: EdgeCheckActiveFileFinderRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeCheckActiveFileFinderResponse:
    """Check if there is an active file finder job for a task."""
    # Authentication
    auth_header = request.headers.get("Authorization") or ""
    if not auth_header.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Unauthorized")
    token = auth_header.removeprefix("Bearer ").strip()
    user, jwt_payload = await _get_user_and_payload(db, token)

    try:
        task_uuid = uuid.UUID(payload.task_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid task ID") from exc

    # Get user's workspace for IDOR protection
    token_workspace_id = jwt_payload.get("workspace_id")

    # Find active job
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

    # IDOR protection: verify workspace ownership
    if active_job and not user.is_super_admin:
        if str(active_job.workspace_id) != token_workspace_id:
            # Job exists but user doesn't have access - treat as no job
            return EdgeCheckActiveFileFinderResponse(has_active_job=False)

    if active_job:
        tool_log_entries = None
        if active_job.tool_log:
            tool_log_entries = [
                ToolLogEntry(
                    tool=entry.get("tool", ""),
                    args=entry.get("args"),
                    status=entry.get("status", ""),
                    timestamp=entry.get("timestamp", ""),
                )
                for entry in active_job.tool_log
            ]
        
        return EdgeCheckActiveFileFinderResponse(
            has_active_job=True,
            job_id=str(active_job.id),
            status=active_job.status,
            tool_log=tool_log_entries,
        )

    return EdgeCheckActiveFileFinderResponse(
        has_active_job=False,
        job_id=None,
        status=None,
        tool_log=None,
    )
