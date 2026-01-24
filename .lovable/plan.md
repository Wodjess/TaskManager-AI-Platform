
# План: Восстановление сессии File Finder

## Проблема

Когда пользователь случайно закрывает окно "Пусть AI найдёт", фоновый job продолжает работать. При повторном открытии wizard появляется ошибка "Too many requests" вместо восстановления прогресса.

## Решение

Добавить механизм восстановления активных job'ов:
1. Бэкенд проверяет наличие активного job (`pending` или `processing`)
2. Если активный job найден — возвращает его ID для продолжения polling
3. Фронтенд продолжает polling вместо показа ошибки

## Изменения

### 1. Backend: `backend/app/api/v1/routers/edge_file_finder.py`

**Изменить endpoint `/start-file-finder` (строки 832-844):**

```text
Было:
- Проверка только на status="pending"
- Возврат 429 ошибки при активном job

Станет:
- Проверка на status IN ("pending", "processing")
- Возврат успешного ответа с существующим jobId
- Добавить флаг "resumed: true" в ответ
```

**Изменить схему ответа:**

Добавить поле `resumed` в `EdgeStartFileFinderResponse` для индикации восстановленной сессии.

### 2. Schema: `backend/app/schemas/edge_file_finder.py`

Добавить опциональное поле:
```python
class EdgeStartFileFinderResponse(BaseModel):
    job_id: str
    status: str
    message: str
    resumed: bool = False  # Новое поле
```

### 3. Frontend: `src/components/TaskSubmissionWizard.tsx`

**Изменить функцию `startFileFinder` (строки 239-258):**

```text
Было:
- При получении jobId запускается polling

Станет:
- Обработка флага "resumed" для показа уведомления
- Логика не меняется — продолжаем polling с полученным jobId
```

**Убрать client-side cooldown проверку для resumed jobs:**

Cooldown проверка на фронтенде (строки 212-231) останется как есть, но бэкенд будет возвращать активный job вместо ошибки, что позволит восстановить сессию.

## Логика работы после изменений

```text
Сценарий: Пользователь закрыл окно и открыл снова

1. Пользователь нажимает "Завершить" → "Пусть AI найдёт"
2. Frontend проверяет cooldown по lastAiVerificationAt
   - Если cooldown активен и job завершён → показываем результат cooldown
   - Если cooldown НЕ активен → отправляем запрос на бэкенд
3. Backend проверяет активные jobs для этой задачи:
   - Если найден job со статусом "pending" или "processing":
     - Возвращаем 202 с job_id и resumed=true
   - Если нет активного job:
     - Проверяем cooldown по last_ai_verification_at
     - Если cooldown активен → 429 ошибка
     - Если нет → создаём новый job
4. Frontend получает ответ:
   - Если resumed=true → показываем toast "Восстановлена предыдущая сессия"
   - Запускаем polling с полученным job_id
```

## Условия показа "Too many requests"

429 ошибка будет показываться только когда:
1. Нет активного job (`pending`/`processing`) для задачи
2. Прошло менее 30 минут с момента последней AI верификации (`last_ai_verification_at`)

---

## Технические детали

### Изменение проверки активного job (edge_file_finder.py)

```python
# Строки 832-844: заменить проверку
from sqlalchemy import or_

# Check for active file finder jobs for this task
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
```

### Добавление поля в схему (edge_file_finder.py)

```python
class EdgeStartFileFinderResponse(BaseModel):
    job_id: str = Field(..., alias="jobId")
    status: str
    message: str
    resumed: bool = False  # Индикатор восстановленной сессии

    class Config:
        populate_by_name = True
```

### Обработка на фронтенде (TaskSubmissionWizard.tsx)

```typescript
// В startFileFinder(), после получения data.jobId:
if (data.resumed) {
  toast({
    title: "Сессия восстановлена",
    description: "Продолжаем отслеживать прогресс поиска",
  });
}
pollFileFinderStatus(data.jobId);
```

## Затронутые файлы

| Файл | Изменение |
|------|-----------|
| `backend/app/schemas/edge_file_finder.py` | Добавить поле `resumed: bool` |
| `backend/app/api/v1/routers/edge_file_finder.py` | Изменить логику проверки активных job |
| `src/components/TaskSubmissionWizard.tsx` | Добавить toast при восстановлении сессии |
