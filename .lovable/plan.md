
# План: Добавить "Загрузить файлы" — третий способ сдачи задачи

## Обзор проблемы

Сотрудники офисов не знакомы с Git (GitLab/GitHub), что делает оба текущих способа сдачи задач недоступными:
- **"Пусть AI найдёт"** — требует, чтобы файлы уже были в репозитории
- **"Найду сам"** — требует знания репозиториев, веток и коммитов

## Решение

Добавить третью кнопку **"Загрузить файлы"**, которая:
1. Позволяет выбрать файлы с компьютера (drag-and-drop или file picker)
2. Отправляет их на сервер для AI-верификации
3. При успешной проверке — автоматически загружает файлы в репозиторий "Uploaded Files"
4. Создаёт репозиторий если его нет, или использует самый старый если их несколько

## Архитектура решения

```text
┌─────────────────────────────────────────────────────────────────────┐
│                      TaskSubmissionWizard                           │
│                                                                     │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────────────────────┐ │
│  │ Пусть AI    │  │ Найду сам   │  │ 📎 Загрузить файлы          │ │
│  │ найдёт      │  │             │  │ (маленькая ссылка снизу)    │ │
│  └─────────────┘  └─────────────┘  └─────────────────────────────┘ │
│                                            │                        │
│                                            ▼                        │
│                         ┌──────────────────────────────────┐       │
│                         │     Step: file-upload            │       │
│                         │  ┌────────────────────────────┐  │       │
│                         │  │  Drag & Drop Zone          │  │       │
│                         │  │  или выбрать файлы         │  │       │
│                         │  │  (макс 10 файлов, 50MB)    │  │       │
│                         │  └────────────────────────────┘  │       │
│                         │         ↓ Проверить              │       │
│                         └──────────────────────────────────┘       │
└─────────────────────────────────────────────────────────────────────┘
                                     │
                                     ▼
┌─────────────────────────────────────────────────────────────────────┐
│                        Backend: edge_file_upload.py                 │
│                                                                     │
│  POST /edge/start-file-upload                                       │
│    ├── Принять multipart/form-data                                  │
│    ├── Сохранить файлы временно в памяти                            │
│    └── Создать job → Background Task                                │
│                                                                     │
│  Background Task:                                                   │
│    1. AI верификация файлов (сравнение с task_description)          │
│    2. Если passed = true:                                           │
│       a. Найти/создать репозиторий "Uploaded Files"                 │
│       b. Закоммитить файлы                                          │
│    3. Обновить job.status и task                                    │
└─────────────────────────────────────────────────────────────────────┘
                                     │
                                     ▼
┌─────────────────────────────────────────────────────────────────────┐
│                     GitProviderService (расширение)                 │
│                                                                     │
│  + find_or_create_uploaded_files_repo(workspace_id)                 │
│    → Найти репозиторий с именем "Uploaded Files" или "uploaded-files│
│    → Если несколько — взять самый старый (по created_at)            │
│    → Если нет — создать новый                                       │
│                                                                     │
│  + commit_files(workspace_id, repo, files, commit_message, branch)  │
│    → GitLab: POST /projects/:id/repository/commits                  │
│    → GitHub: PUT /repos/:owner/:repo/contents/:path для каждого     │
└─────────────────────────────────────────────────────────────────────┘
```

## Изменения в файлах

### 1. Frontend: Обновить TaskSubmissionWizard

**Файл:** `src/components/TaskSubmissionWizard.tsx`

**Изменения:**
- Добавить новый тип шага: `'file-upload' | 'file-upload-verification'`
- Добавить состояние для загруженных файлов
- Добавить маленькую ссылку под двумя основными кнопками
- Реализовать Drag & Drop зону для файлов
- Реализовать polling для нового эндпоинта

```typescript
// Новые типы
type WizardStep = 
  | 'method-selection'
  | 'ai-search'
  | 'file-upload'              // ← Новый шаг
  | 'file-upload-verification' // ← Новый шаг  
  | 'repo-branch'
  | 'commit-selection'
  | 'manual-verification'
  | 'result';

// Новое состояние
const [uploadedFiles, setUploadedFiles] = useState<File[]>([]);

// UI: маленькая ссылка под основными кнопками
<div className="mt-8 text-center">
  <button 
    onClick={handleSelectFileUpload}
    className="text-sm text-muted-foreground hover:text-primary underline"
  >
    📎 Загрузить файлы напрямую
  </button>
</div>
```

### 2. Frontend: Drag & Drop компонент

**Файл:** `src/components/TaskSubmissionWizard.tsx` (inline)

Добавить Drag & Drop зону с ограничениями:
- Максимум 10 файлов
- Максимум 50MB на файл
- Показывать список выбранных файлов с возможностью удаления

### 3. Backend: Новый эндпоинт для загрузки файлов

**Файл:** `backend/app/api/v1/routers/edge_file_upload.py` (новый)

```python
from fastapi import APIRouter, File, UploadFile, BackgroundTasks, Depends, Form
from typing import List

router = APIRouter(prefix="/edge", tags=["edge-ai"])

MAX_FILES = 10
MAX_FILE_SIZE = 50 * 1024 * 1024  # 50MB

@router.post("/start-file-upload")
async def start_file_upload(
    task_id: str = Form(...),
    task_description: str = Form(...),
    files: List[UploadFile] = File(...),
    request: Request,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
):
    # Валидация
    if len(files) > MAX_FILES:
        raise HTTPException(400, f"Maximum {MAX_FILES} files allowed")
    
    for file in files:
        if file.size > MAX_FILE_SIZE:
            raise HTTPException(400, f"File {file.filename} exceeds 50MB limit")
    
    # Проверка cooldown (30 минут)
    # Создание job
    # Чтение содержимого файлов в память
    # Запуск background task
    
    return {"jobId": str(job.id), "status": "pending"}


async def _run_file_upload_verification(
    job_id: uuid.UUID,
    workspace_id: str,
    task_id: uuid.UUID,
    files_content: list[dict],  # [{filename, content_bytes}]
):
    """
    1. Извлечь текст из файлов (использовать _parse_office_file если нужно)
    2. Сформировать prompt для AI
    3. Вызвать AIClient для верификации
    4. Если passed: загрузить файлы в репозиторий
    """
```

### 4. Backend: Новая таблица для job-ов

**Файл:** `backend/app/db/models/file_upload_job.py` (новый)

```python
from sqlalchemy import Column, String, DateTime, ForeignKey, Text
from sqlalchemy.dialects.postgresql import UUID, JSONB
import uuid

class FileUploadJob(Base):
    __tablename__ = "file_upload_jobs"
    
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    workspace_id = Column(UUID(as_uuid=True), ForeignKey("workspaces.id"), nullable=False)
    task_id = Column(UUID(as_uuid=True), ForeignKey("tasks.id"), nullable=False)
    status = Column(String(50), default="pending")  # pending, processing, completed, failed
    result = Column(JSONB)  # {passed, confidence, feedback, commit_sha, repo}
    error_message = Column(Text)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), onupdate=func.now())
    completed_at = Column(DateTime(timezone=True))
```

### 5. Backend: Расширить GitProviderService

**Файл:** `backend/app/services/git_providers.py`

Добавить методы:

```python
async def find_or_create_uploaded_files_repo(
    self, workspace_id: str
) -> dict:
    """
    Найти репозиторий 'Uploaded Files' или 'uploaded-files'.
    Если несколько — вернуть самый старый.
    Если нет — создать новый.
    """
    provider = await self._resolve_provider(workspace_id)
    
    if provider.provider == "gitlab":
        return await self._find_or_create_gitlab_uploaded_repo(...)
    elif provider.provider == "github":
        return await self._find_or_create_github_uploaded_repo(...)


async def commit_files_to_repo(
    self,
    workspace_id: str,
    repo: str,  # full_name или path_with_namespace
    files: list[dict],  # [{path, content_b64, encoding}]
    commit_message: str,
    branch: str = "main",
) -> dict:
    """
    Создать коммит с несколькими файлами.
    GitLab: POST /projects/:id/repository/commits (actions: create/update)
    GitHub: последовательные PUT для каждого файла
    """
```

### 6. SQL миграция

**Файл:** `SQL design/source/08-file-upload-jobs.sql` (новый)

```sql
CREATE TABLE file_upload_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    status VARCHAR(50) DEFAULT 'pending',
    result JSONB,
    error_message TEXT,
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now(),
    completed_at TIMESTAMPTZ
);

ALTER TABLE file_upload_jobs ENABLE ROW LEVEL SECURITY;

CREATE POLICY file_upload_jobs_workspace_isolation ON file_upload_jobs
    USING (workspace_id IN (
        SELECT wm.workspace_id FROM workspace_members wm 
        WHERE wm.user_id = current_setting('app.current_user_id')::uuid
    ));

CREATE INDEX idx_file_upload_jobs_task ON file_upload_jobs(task_id);
CREATE INDEX idx_file_upload_jobs_status ON file_upload_jobs(status);
```

## UI Flow: Загрузка файлов

```text
┌─────────────────────────────────────────────────────────────────┐
│   Экран выбора метода (method-selection)                        │
│                                                                 │
│   ┌─────────────────┐     ┌─────────────────┐                  │
│   │   🤖 Пусть AI   │     │   🔍 Найду сам  │                  │
│   │      найдёт     │     │                 │                  │
│   └─────────────────┘     └─────────────────┘                  │
│                                                                 │
│                📎 Загрузить файлы напрямую                      │
│                    (небольшая ссылка)                           │
└─────────────────────────────────────────────────────────────────┘
                              │ клик
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│   Экран загрузки файлов (file-upload)                           │
│                                                                 │
│   ┌─────────────────────────────────────────────────────────┐  │
│   │                                                         │  │
│   │     ┌───────────────────────────────────────────┐       │  │
│   │     │                                           │       │  │
│   │     │         Перетащите файлы сюда            │       │  │
│   │     │                                           │       │  │
│   │     │       или нажмите чтобы выбрать          │       │  │
│   │     │                                           │       │  │
│   │     │         (макс. 10 файлов, 50MB)          │       │  │
│   │     │                                           │       │  │
│   │     └───────────────────────────────────────────┘       │  │
│   │                                                         │  │
│   │   Выбранные файлы:                                      │  │
│   │   • report.docx (245 KB)                      [✕]       │  │
│   │   • data.xlsx (1.2 MB)                        [✕]       │  │
│   │   • spec.pdf (890 KB)                         [✕]       │  │
│   │                                                         │  │
│   └─────────────────────────────────────────────────────────┘  │
│                                                                 │
│   [← Назад]                              [Начать проверку →]   │
└─────────────────────────────────────────────────────────────────┘
                              │ клик
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│   Экран верификации (file-upload-verification)                  │
│                                                                 │
│                        ⏳                                        │
│              Проверяем ваши файлы...                            │
│                                                                 │
│        AI анализирует содержимое на соответствие задаче         │
└─────────────────────────────────────────────────────────────────┘
                              │ завершено
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│   Экран результата (result)                                     │
│                                                                 │
│                     ✅ / ❌                                      │
│              Проверка пройдена! / Проверка не пройдена          │
│                                                                 │
│              Уверенность: 87%                                   │
│                                                                 │
│        Файлы загружены в репозиторий:                           │
│        uploaded-files/task-{id}/...                             │
│                                                                 │
│                        [Закрыть]                                │
└─────────────────────────────────────────────────────────────────┘
```

## Логика репозитория "Uploaded Files"

```python
async def _find_or_create_gitlab_uploaded_repo(
    self, client, token, base_url
) -> dict:
    """
    1. GET /projects?search=Uploaded+Files&owned=true
    2. Фильтровать по name == 'Uploaded Files' или path == 'uploaded-files'
    3. Если найдено несколько — сортировать по created_at ASC, взять первый
    4. Если не найдено — POST /projects {name: 'Uploaded Files'}
    5. Вернуть {id, path_with_namespace, default_branch}
    """
```

## Commit структура

При успешной верификации файлы загружаются в структуру:
```
uploaded-files/
├── task-{uuid}/
│   ├── {timestamp}/
│   │   ├── file1.docx
│   │   ├── file2.xlsx
│   │   └── file3.pdf
```

Commit message:
```
Task submission: {task_title}

Task ID: {task_id}
Submitted by: {username}
Verification confidence: {confidence}%
```

## Ограничения и защиты

| Аспект | Значение | Обоснование |
|--------|----------|-------------|
| Максимум файлов | 10 | Ограничение объёма |
| Максимум размер файла | 50MB | Защита от OOM |
| Cooldown | 30 минут | Как и у других методов |
| Поддерживаемые форматы | Все | Для не-офисных: только имя и размер в prompt |
| Timeout | 15 минут | Защита от зависания |

## Итоговый список файлов

| # | Файл | Изменение |
|---|------|-----------|
| 1 | `src/components/TaskSubmissionWizard.tsx` | Добавить file-upload шаги, Drag&Drop, новый polling |
| 2 | `backend/app/api/v1/routers/edge_file_upload.py` | Новый — эндпоинты upload |
| 3 | `backend/app/schemas/edge_file_upload.py` | Новый — Pydantic схемы |
| 4 | `backend/app/db/models/file_upload_job.py` | Новый — SQLAlchemy модель |
| 5 | `backend/app/services/git_providers.py` | Добавить методы создания репо и коммита |
| 6 | `backend/app/api/v1/api.py` | Зарегистрировать новый router |
| 7 | `backend/app/db/models/__init__.py` | Добавить импорт FileUploadJob |
| 8 | `SQL design/source/08-file-upload-jobs.sql` | Новый — миграция |

## Преимущества решения

1. **Не требует знания Git** — пользователь просто загружает файлы
2. **Интеграция с существующим AI** — использует ту же логику верификации
3. **Автоматическая организация** — файлы структурированы по задачам
4. **Аудит** — все загрузки сохраняются в Git с историей
5. **Консистентность** — те же cooldown и лимиты что и у других методов
