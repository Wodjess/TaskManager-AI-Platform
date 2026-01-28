
# План: Добавить инструмент Open_Office для чтения бинарных файлов

## Обзор

Инструмент `open_office` позволит AI агенту File Finder открывать и читать содержимое офисных файлов:
- **PDF** — извлечение текста из PDF документов
- **Word (.docx)** — извлечение текста из документов Microsoft Word
- **Excel (.xlsx)** — извлечение данных из таблиц Excel

## Архитектура решения

```text
┌─────────────────────────────────────────────────────────────────┐
│                         File Finder Agent                        │
│                                                                  │
│  open_office(repo, file_path, branch)                           │
│       │                                                          │
│       ▼                                                          │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │ git_providers.get_file_content_raw()                      │   │
│  │   - GitHub: GET /repos/{owner}/{repo}/contents/{path}     │   │
│  │   - GitLab: GET /projects/{id}/repository/files/{path}    │   │
│  │   - Возвращает bytes (base64 → raw binary)                │   │
│  └──────────────────────────────────────────────────────────┘   │
│       │                                                          │
│       ▼                                                          │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │ Парсинг в зависимости от расширения:                      │   │
│  │   .pdf  → pypdf.PdfReader                                 │   │
│  │   .docx → python-docx (Document)                          │   │
│  │   .xlsx → openpyxl (load_workbook)                        │   │
│  └──────────────────────────────────────────────────────────┘   │
│       │                                                          │
│       ▼                                                          │
│   Текст (первые 5000 символов)                                  │
└─────────────────────────────────────────────────────────────────┘
```

## Изменения в файлах

### 1. Добавить зависимости

**Файл:** `backend/requirements.txt`

Добавить библиотеки для парсинга:
```text
pypdf>=4.0.0,<5.0.0
python-docx>=1.1.0,<2.0.0
openpyxl>=3.1.0,<4.0.0
```

### 2. Добавить метод для получения бинарного содержимого

**Файл:** `backend/app/services/git_providers.py`

Создать новый метод `get_file_content_raw()` который возвращает `bytes | None`:

```python
async def get_file_content_raw(
    self,
    workspace_id: str,
    repo: str,
    file_path: str,
    branch: str,
) -> bytes | None:
    """Получить бинарное содержимое файла (для PDF, DOCX, XLSX)."""
    provider = await self._resolve_provider(workspace_id)
    timeout = httpx.Timeout(30.0)
    
    if provider.provider == "github":
        async with httpx.AsyncClient(timeout=timeout) as client:
            return await self._get_github_file_content_raw(
                client, provider.token, repo, file_path, branch
            )
    if provider.provider == "gitlab":
        async with httpx.AsyncClient(timeout=timeout) as client:
            project = await self._find_gitlab_project(
                client, provider.token, provider.base_url, repo
            )
            return await self._get_gitlab_file_content_raw(
                client, provider.token, provider.base_url,
                project["id"], file_path, branch
            )
    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail="Unsupported git provider",
    )
```

И приватные методы:

```python
async def _get_github_file_content_raw(
    self, client: httpx.AsyncClient, token: str,
    full_name: str, path: str, ref: str
) -> bytes | None:
    headers = {"Authorization": f"Bearer {token}"}
    encoded_path = quote(path, safe="")
    url = f"{GITHUB_API_BASE}/repos/{full_name}/contents/{encoded_path}"
    response = await client.get(url, headers=headers, params={"ref": ref})
    if response.status_code == 404:
        return None
    if response.status_code >= 400:
        raise HTTPException(...)
    data = response.json()
    content = data.get("content")
    if not content:
        return None
    return base64.b64decode(content)  # bytes, не str


async def _get_gitlab_file_content_raw(
    self, client: httpx.AsyncClient, token: str,
    base_url: str, project_id: int, path: str, ref: str
) -> bytes | None:
    headers = {"PRIVATE-TOKEN": token}
    encoded_path = quote(path, safe="")
    url = f"{base_url}/projects/{project_id}/repository/files/{encoded_path}"
    response = await client.get(url, headers=headers, params={"ref": ref})
    if response.status_code == 404:
        return None
    if response.status_code >= 400:
        raise HTTPException(...)
    data = response.json()
    content = data.get("content")
    if not content:
        return None
    return base64.b64decode(content)  # bytes, не str
```

### 3. Добавить определение инструмента

**Файл:** `backend/app/api/v1/routers/edge_file_finder.py`

```python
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
```

Добавить в `ALL_TOOLS`:
```python
ALL_TOOLS = [
    LIST_REPOS_TOOL,
    SEARCH_CODE_TOOL,
    GET_FILE_CONTENT_TOOL,
    LIST_REPO_FILES_TOOL,
    SEARCH_FILES_BY_NAME_TOOL,
    LIST_BRANCHES_TOOL,
    GET_EMPLOYEE_COMMITS_TOOL,
    GET_FILE_BLAME_TOOL,
    GET_COMMIT_DETAILS_TOOL,
    GET_FILE_HISTORY_TOOL,
    OPEN_OFFICE_TOOL,      # ← Новый инструмент
    VERIFY_COMPLETION_TOOL,
]
```

### 4. Добавить функцию парсинга Office файлов

**Файл:** `backend/app/api/v1/routers/edge_file_finder.py`

```python
import io
from pypdf import PdfReader
from docx import Document as DocxDocument
from openpyxl import load_workbook


OFFICE_EXTENSIONS = {".pdf", ".docx", ".xlsx", ".xls"}
MAX_OFFICE_CONTENT_LENGTH = 5000


def _parse_pdf(content: bytes) -> str:
    """Извлечь текст из PDF файла."""
    try:
        reader = PdfReader(io.BytesIO(content))
        text_parts = []
        for page in reader.pages[:50]:  # Максимум 50 страниц
            text = page.extract_text()
            if text:
                text_parts.append(text)
        return "\n".join(text_parts)
    except Exception as e:
        return f"Ошибка при чтении PDF: {e}"


def _parse_docx(content: bytes) -> str:
    """Извлечь текст из Word документа."""
    try:
        doc = DocxDocument(io.BytesIO(content))
        paragraphs = [p.text for p in doc.paragraphs if p.text.strip()]
        return "\n".join(paragraphs)
    except Exception as e:
        return f"Ошибка при чтении DOCX: {e}"


def _parse_xlsx(content: bytes) -> str:
    """Извлечь данные из Excel файла."""
    try:
        wb = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
        text_parts = []
        for sheet_name in wb.sheetnames[:5]:  # Максимум 5 листов
            sheet = wb[sheet_name]
            text_parts.append(f"--- Лист: {sheet_name} ---")
            rows_collected = 0
            for row in sheet.iter_rows(values_only=True):
                if rows_collected >= 100:  # Максимум 100 строк на лист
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
    """Определить тип файла и извлечь текст."""
    extension = os.path.splitext(file_path)[1].lower()
    
    if extension == ".pdf":
        return _parse_pdf(content)
    elif extension == ".docx":
        return _parse_docx(content)
    elif extension in (".xlsx", ".xls"):
        return _parse_xlsx(content)
    else:
        return f"Неподдерживаемый формат файла: {extension}"
```

### 5. Добавить функцию-исполнитель инструмента

**Файл:** `backend/app/api/v1/routers/edge_file_finder.py`

```python
async def _execute_open_office(
    db: AsyncSession,
    workspace_id: str,
    repo: str,
    file_path: str,
    branch: str = "main"
) -> str:
    """Открыть офисный документ и извлечь текст."""
    # Проверяем расширение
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
        
        # Ограничение размера файла (10MB)
        if len(content) > 10 * 1024 * 1024:
            return f"Файл {file_path} слишком большой ({len(content) // 1024 // 1024}MB). Максимум: 10MB"
        
        # Парсим файл
        text = _parse_office_file(file_path, content)
        
        # Обрезаем если слишком длинный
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
```

### 6. Добавить обработку в `_execute_tool`

**Файл:** `backend/app/api/v1/routers/edge_file_finder.py`

```python
async def _execute_tool(
    db: AsyncSession, workspace_id: str, tool_name: str, tool_args: dict
) -> str | dict:
    # ... существующие инструменты ...
    
    if tool_name == "open_office":
        return await _execute_open_office(
            db, workspace_id,
            tool_args.get("repo", ""),
            tool_args.get("file_path", ""),
            tool_args.get("branch", "main"),
        )
    
    # ... verify_completion и unknown tool ...
```

### 7. Обновить системный промпт

**Файл:** `backend/app/api/v1/routers/edge_file_finder.py`

Добавить описание нового инструмента в `_build_system_prompt`:

```python
def _build_system_prompt(assignee_username: str) -> str:
    return f"""...
ИНСТРУМЕНТЫ:
- list_repos: Список доступных репозиториев
- search_code: Поиск по коду (можно фильтровать по языку)
- get_file_content: Содержимое файла с авторами
- list_repo_files: Структура репозитория (поддерживает рекурсивный обход)
- get_employee_commits: Коммиты сотрудника с изменёнными файлами
- get_commit_details: Детали коммита
- get_file_history: История изменений файла
- get_file_blame: Авторы файла (проверить владение)
- open_office: Открыть офисные документы (PDF, Word, Excel) и извлечь текст
- verify_completion: ФИНАЛЬНЫЙ ШАГ когда нашёл файлы
...
"""
```

## Итоговый список изменений

| # | Файл | Изменение |
|---|------|-----------|
| 1 | `requirements.txt` | Добавить pypdf, python-docx, openpyxl |
| 2 | `git_providers.py` | Добавить `get_file_content_raw()` и приватные методы |
| 3 | `edge_file_finder.py` | Добавить `OPEN_OFFICE_TOOL` |
| 4 | `edge_file_finder.py` | Добавить в `ALL_TOOLS` |
| 5 | `edge_file_finder.py` | Добавить функции парсинга `_parse_pdf`, `_parse_docx`, `_parse_xlsx` |
| 6 | `edge_file_finder.py` | Добавить `_execute_open_office` |
| 7 | `edge_file_finder.py` | Обновить `_execute_tool` |
| 8 | `edge_file_finder.py` | Обновить системный промпт |

## Ограничения и защиты

| Аспект | Значение | Обоснование |
|--------|----------|-------------|
| Максимальный размер файла | 50MB | Защита от OOM |
| Максимум страниц PDF | 50 | Оптимизация времени парсинга |
| Максимум листов Excel | 5 | Ограничение объёма данных |
| Максимум строк на лист | 300 | Читаемость результата |
| Максимум символов в ответе | 11900 | Не перегружать контекст LLM |

## Поддерживаемые форматы

| Формат | Расширения | Библиотека |
|--------|------------|------------|
| PDF | .pdf | pypdf |
| Microsoft Word | .docx | python-docx |
| Microsoft Excel | .xlsx, .xls | openpyxl |

## Ожидаемое использование агентом

```text
Агент: Вижу в коммите файл docs/requirements.pdf. Открою его.

[Вызов] open_office(repo="owner/project", file_path="docs/requirements.pdf", branch="main")

[Результат]
📄 Офисный документ: docs/requirements.pdf
Размер: 245KB

Содержимое:
Техническое задание
1. Реализовать авторизацию пользователей
2. Добавить REST API для управления задачами
...
```
