
# План исправления: Бесконечная загрузка после File Upload

## Диагностика

### Проблема
После успешного завершения верификации на бэкенде (`Verification completed: passed=True, confidence=100`), клиент продолжает показывать бесконечную загрузку.

### Корневая причина
**Несоответствие camelCase/snake_case** между бэкендом и фронтендом:

**Бэкенд** (`backend/app/schemas/edge_file_upload.py`):
```python
class EdgeStartFileUploadResponse(BaseModel):
    job_id: str  # ← snake_case, БЕЗ alias
```

**Фронтенд** (`src/components/TaskSubmissionWizard.tsx`, строка 530):
```javascript
if (data.jobId) {  // ← ожидает camelCase
  pollFileUploadStatus(data.jobId);
}
```

Условие `data.jobId` всегда `undefined`, потому что бэкенд возвращает `job_id`. Polling **не запускается**, UI остаётся в состоянии загрузки.

### Почему логи показывают успех?
Background task выполняется независимо от polling — он запускается на бэкенде через `background_tasks.add_task()`. Просто фронтенд не опрашивает статус.

## Исправление

### Файл: `backend/app/schemas/edge_file_upload.py`

Добавить alias для camelCase и `Config` класс по аналогии с `edge_file_finder.py`:

```python
from pydantic import BaseModel, Field

class EdgeStartFileUploadResponse(BaseModel):
    job_id: str = Field(..., alias="jobId")
    status: str
    message: str | None = None
    
    class Config:
        populate_by_name = True


class EdgeCheckFileUploadRequest(BaseModel):
    job_id: str = Field(..., alias="jobId")
    
    class Config:
        populate_by_name = True


class FileUploadResult(BaseModel):
    passed: bool
    confidence: int = 0
    feedback: str = ""
    commit_sha: str | None = Field(None, alias="commitSha")
    repo: str | None = None
    
    class Config:
        populate_by_name = True


class EdgeCheckFileUploadResponse(BaseModel):
    status: str
    result: FileUploadResult | None = None
    error_message: str | None = Field(None, alias="errorMessage")
    
    class Config:
        populate_by_name = True
```

### Файл: `src/components/TaskSubmissionWizard.tsx`

Также нужно исправить обращение к полям ответа на camelCase:

Строка 551:
```javascript
// Было:
const data = await api.post<any>('/edge/check-file-upload', { job_id: jobId });

// Станет (после изменения схемы на бэкенде):
const data = await api.post<any>('/edge/check-file-upload', { jobId: jobId });
```

Строки 560-561:
```javascript
// Было:
commitSha: data.result?.commit_sha,

// Станет:
commitSha: data.result?.commitSha,
```

Строка 577:
```javascript
// Было:
feedback: data.error_message || 'Не удалось проверить файлы',

// Станет:
feedback: data.errorMessage || 'Не удалось проверить файлы',
```

## Список изменений

| Файл | Изменение |
|------|-----------|
| `backend/app/schemas/edge_file_upload.py` | Добавить alias для camelCase и `Config` класс |
| `src/components/TaskSubmissionWizard.tsx` | Обновить имена полей на camelCase |

## Проверка после исправления

1. Загрузить Excel файл через интерфейс
2. Убедиться что polling запустился (можно увидеть в Network tab)
3. Дождаться завершения верификации
4. Убедиться что результат отобразился корректно (success или failure)
5. Проверить что файл появился в GitLab репозитории

## Время на исправление

~10 минут на правку кода + тестирование
