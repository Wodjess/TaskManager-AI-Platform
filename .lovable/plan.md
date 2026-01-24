

# План: Улучшение File Finder - расширение инструментов поиска кода

## Обзор

File Finder - AI агент для верификации задач без выбора конкретного коммита. Сейчас у него 6 инструментов для поиска кода. Предлагаемые улучшения значительно расширят его возможности.

## Текущее состояние инструментов

| Инструмент | Возможности | Ограничения |
|------------|-------------|-------------|
| `search_code` | Поиск по тексту в репо | Нет regex, нет фильтрации по языку, до 10 результатов |
| `get_file_content` | Содержимое + 5 авторов | Нет истории изменений файла |
| `get_employee_commits` | Коммиты за N дней | Нет фильтрации по репо, нет изменённых файлов в ответе |
| `list_repo_files` | Структура папки | Один уровень вложенности |
| `get_file_blame` | 10 последних авторов | Нет детализации по строкам |

## Предлагаемые изменения

### 1. Улучшение `search_code` - Regex, фильтрация, пагинация

**Изменения в файле:** `backend/app/services/git_providers.py`

Расширить метод `search_code`:
```python
async def search_code(
    self,
    workspace_id: str,
    repo: str,
    query: str,
    branch: str = "main",
    per_page: int = 10,
    page: int = 1,              # NEW: пагинация
    language: str | None = None, # NEW: фильтр по языку (python, typescript, etc)
    use_regex: bool = False,     # NEW: regex поиск
) -> dict[str, Any]:
```

**Изменения в файле:** `backend/app/api/v1/routers/edge_file_finder.py`

Обновить определение инструмента:
```python
SEARCH_CODE_TOOL = {
    "type": "function",
    "function": {
        "name": "search_code",
        "description": "Поиск по коду в репозитории с поддержкой regex и фильтрации по языку",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Поисковый запрос или regex паттерн"},
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                "branch": {"type": "string", "default": "main"},
                "language": {"type": "string", "description": "Язык программирования (python, typescript, javascript, go, java и т.д.)"},
                "use_regex": {"type": "boolean", "default": False, "description": "Использовать regex для поиска"},
                "page": {"type": "integer", "default": 1, "description": "Страница результатов"},
            },
            "required": ["query", "repo"],
        },
    },
}
```

**Примечание:** GitHub Code Search API не поддерживает regex напрямую. Для regex-поиска потребуется:
- Для GitHub: использовать Content API + локальная фильтрация
- Для GitLab: использовать Advanced Search с `scope=blobs`

Фильтрация по языку:
- GitHub: добавить `language:python` в query
- GitLab: добавить расширения файлов в фильтр

---

### 2. Улучшение `get_file_content` - История изменений

**Изменения в файле:** `backend/app/services/git_providers.py`

Добавить новый метод:
```python
async def get_file_history(
    self,
    workspace_id: str,
    repo: str,
    file_path: str,
    branch: str = "main",
    limit: int = 10,
) -> list[dict[str, Any]]:
    """
    Get file change history.
    Returns: [{"sha", "author", "date", "message", "additions", "deletions"}]
    """
```

**Изменения в файле:** `backend/app/api/v1/routers/edge_file_finder.py`

Добавить новый инструмент:
```python
GET_FILE_HISTORY_TOOL = {
    "type": "function",
    "function": {
        "name": "get_file_history",
        "description": "Получить историю изменений файла с подробностями коммитов",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Полное имя репозитория (owner/repo)"},
                "file_path": {"type": "string", "description": "Путь к файлу"},
                "branch": {"type": "string", "default": "main"},
                "limit": {"type": "integer", "default": 10, "description": "Количество записей"},
            },
            "required": ["repo", "file_path"],
        },
    },
}
```

---

### 3. Улучшение `get_employee_commits` - Фильтрация и файлы

**Изменения в файле:** `backend/app/api/v1/routers/edge_file_finder.py`

Обновить определение инструмента:
```python
GET_EMPLOYEE_COMMITS_TOOL = {
    "type": "function",
    "function": {
        "name": "get_employee_commits",
        "description": "Получить коммиты сотрудника с измененными файлами",
        "parameters": {
            "type": "object",
            "properties": {
                "git_username": {"type": "string", "description": "Git username сотрудника"},
                "days": {"type": "integer", "default": 60},
                "repos": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Фильтр по репозиториям (опционально). Если не указано - все репо"
                },
                "include_files": {"type": "boolean", "default": True, "description": "Включить список измененных файлов"}
            },
            "required": ["git_username"],
        },
    },
}
```

Обновить executor `_execute_get_employee_commits`:
- Добавить параметр `repos` для фильтрации
- Добавить вызов `list_commit_files_basic` для получения изменённых файлов

---

### 4. Улучшение `list_repo_files` - Рекурсивный обход

**Изменения в файле:** `backend/app/api/v1/routers/edge_file_finder.py`

Обновить определение:
```python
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
                "recursive": {"type": "boolean", "default": False, "description": "Рекурсивный обход"},
                "max_depth": {"type": "integer", "default": 3, "description": "Максимальная глубина (1-5)"},
            },
            "required": ["repo"],
        },
    },
}
```

**Примечание:** `get_repo_tree` уже поддерживает `recursive=True` для GitLab. Для GitHub тоже (params: `recursive: 1`). Нужно добавить:
- Параметр `max_depth` для ограничения глубины
- Фильтрацию результатов по глубине

---

### 5. Улучшение `get_file_blame` - Детализация по строкам

**Изменения в файле:** `backend/app/services/git_providers.py`

Добавить метод:
```python
async def get_file_blame_detailed(
    self,
    workspace_id: str,
    repo: str,
    file_path: str,
    branch: str = "main",
    start_line: int | None = None,
    end_line: int | None = None,
) -> list[dict[str, Any]]:
    """
    Get detailed blame information for file.
    Returns: [{"lines": "1-15", "author", "date", "commit_sha", "content_preview"}]
    """
```

API endpoints:
- GitHub: `GET /repos/{owner}/{repo}/blame/{commit_sha}/{path}` (не официальный, но работает)
- GitLab: `GET /projects/{id}/repository/files/{file_path}/blame?ref={branch}`

---

### 6. Новые инструменты

#### 6.1 `get_commit_details`

**Файл:** `backend/app/services/git_providers.py`
```python
async def get_commit_details(
    self,
    workspace_id: str,
    repo: str,
    commit_sha: str,
) -> dict[str, Any]:
    """
    Get detailed commit information.
    Returns: {sha, message, author, date, files_changed, additions, deletions, parent_shas}
    """
```

**Файл:** `backend/app/api/v1/routers/edge_file_finder.py`
```python
GET_COMMIT_DETAILS_TOOL = {
    "type": "function",
    "function": {
        "name": "get_commit_details",
        "description": "Получить детали коммита: автор, сообщение, изменённые файлы, статистика",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string"},
                "commit_sha": {"type": "string", "description": "SHA коммита"},
            },
            "required": ["repo", "commit_sha"],
        },
    },
}
```

#### 6.2 `find_dependencies`

**Файл:** `backend/app/api/v1/routers/edge_file_finder.py`
```python
FIND_DEPENDENCIES_TOOL = {
    "type": "function",
    "function": {
        "name": "find_dependencies",
        "description": "Найти файлы, которые импортируют или используют указанный файл/модуль",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string"},
                "file_path": {"type": "string", "description": "Путь к файлу или имя модуля"},
                "branch": {"type": "string", "default": "main"},
            },
            "required": ["repo", "file_path"],
        },
    },
}
```

Реализация через `search_code` с паттернами импорта:
- Python: `import module_name`, `from module_name import`
- TypeScript/JS: `import ... from 'path'`, `require('path')`

#### 6.3 `compare_commits` (опционально)

Сравнение двух коммитов для понимания изменений между ними.

---

## Изменения по файлам

### `backend/app/services/git_providers.py`

| Изменение | Строки |
|-----------|--------|
| Расширить `search_code` - добавить `page`, `language`, `use_regex` | ~1674-1818 |
| Добавить `get_file_history` | Новый метод |
| Добавить `get_file_blame_detailed` | Новый метод |
| Добавить `get_commit_details` | Новый метод |

### `backend/app/api/v1/routers/edge_file_finder.py`

| Изменение | Строки |
|-----------|--------|
| Обновить `SEARCH_CODE_TOOL` | ~52-67 |
| Обновить `GET_EMPLOYEE_COMMITS_TOOL` | ~103-117 |
| Обновить `LIST_REPO_FILES_TOOL` | ~86-101 |
| Добавить `GET_FILE_HISTORY_TOOL` | Новый |
| Добавить `GET_COMMIT_DETAILS_TOOL` | Новый |
| Добавить `FIND_DEPENDENCIES_TOOL` | Новый |
| Обновить `ALL_TOOLS` список | ~165-173 |
| Добавить executor'ы для новых инструментов | ~445-493 |
| Обновить system prompt | ~176-212 |

---

## Приоритизация

### Высокий приоритет (критично для поиска):
1. **`get_employee_commits` + файлы** - Агенту нужно знать какие файлы изменил исполнитель
2. **`get_commit_details`** - Детальная информация о конкретном коммите
3. **`list_repo_files` + recursive** - Полная структура репозитория

### Средний приоритет (улучшение качества):
4. **`search_code` + language filter** - Фильтрация по языку снизит шум
5. **`get_file_history`** - История изменений файла
6. **`get_file_blame_detailed`** - Детализация по строкам

### Низкий приоритет (дополнительные возможности):
7. **`find_dependencies`** - Поиск зависимостей
8. **`search_code` + regex** - Сложная реализация, ограниченная польза

---

## Технические детали

### Ограничения API

**GitHub:**
- Code Search API: 10 запросов/мин для неаутентифицированных, 30/мин для аутентифицированных
- Нет нативной поддержки regex в search
- Blame API неофициальный

**GitLab:**
- Лимиты зависят от инстанса
- Advanced Search требует Elasticsearch (не на всех инстансах)
- Blame API официальный: `/files/{path}/blame`

### Обработка ошибок

Все новые методы должны следовать паттерну существующих:
```python
try:
    # API call
except HTTPException as e:
    if e.status_code in (403, 429):
        return json.dumps({"error": "rate_limited", "message": "..."})
    return f"Ошибка: {e.detail}"
```

### Обновление System Prompt

Добавить описание новых инструментов в `_build_system_prompt`:
```python
ИНСТРУМЕНТЫ:
- list_repos: Список доступных репозиториев
- search_code: Поиск по коду (поддержка фильтрации по языку)
- get_file_content: Содержимое файла с авторами
- get_file_history: История изменений файла (NEW)
- list_repo_files: Структура репозитория (рекурсивный обход)
- get_employee_commits: Коммиты сотрудника с измененными файлами
- get_commit_details: Детали конкретного коммита (NEW)
- get_file_blame: Авторы файла с детализацией по строкам
- find_dependencies: Поиск файлов, использующих модуль (NEW)
- verify_completion: ФИНАЛЬНЫЙ ШАГ
```

---

## Ожидаемый результат

После внедрения всех улучшений File Finder сможет:

1. **Быстрее находить релевантные файлы** - фильтрация по языку, recursive tree
2. **Точнее определять авторство** - детальный blame, история изменений
3. **Понимать контекст изменений** - детали коммитов, список файлов в коммите
4. **Находить связанный код** - поиск зависимостей

Это повысит confidence score агента и снизит количество false-negative результатов.

