
# Аудит кода "Пусть AI найдёт сам" (File Finder)

## Результат аудита: Готов к Production с исправлениями

Код в целом хорошо структурирован и готов к production, но есть **4 проблемы безопасности**, **3 проблемы качества кода** и **2 проблемы надёжности**, которые требуют исправления.

---

## 1. КРИТИЧЕСКИЕ проблемы безопасности

### 1.1 IDOR в `/check-file-finder` (Высокий приоритет)

**Проблема:** Эндпоинт позволяет любому авторизованному пользователю просматривать результаты ЛЮБОЙ job по её UUID, даже если job принадлежит другому workspace.

**Файл:** `backend/app/api/v1/routers/edge_file_finder.py`, строки 1322-1378

**Текущий код:**
```python
async def check_file_finder(...):
    user, _ = await _get_user_and_payload(db, token)
    job = await db.get(FileFinderJob, job_uuid)
    if not job:
        raise HTTPException(...)
    # НЕТ ПРОВЕРКИ workspace_id!
    return EdgeCheckFileFinderResponse(...)
```

**Исправление:**
```python
async def check_file_finder(...):
    user, payload = await _get_user_and_payload(db, token)
    job = await db.get(FileFinderJob, job_uuid)
    if not job:
        raise HTTPException(...)
    
    # Проверяем принадлежность к workspace
    token_workspace_id = payload.get("workspace_id")
    if not user.is_super_admin:
        if str(job.workspace_id) != token_workspace_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Access denied to this job"
            )
    
    return EdgeCheckFileFinderResponse(...)
```

---

### 1.2 IDOR в `/check-active-file-finder` (Высокий приоритет)

**Проблема:** Аналогичная проблема — нет проверки workspace для найденной job.

**Файл:** `backend/app/api/v1/routers/edge_file_finder.py`, строки 1385-1440

**Исправление:** Добавить проверку `job.workspace_id == user_workspace_id` после получения `active_job`.

---

### 1.3 Отсутствует RLS на таблице `file_finder_jobs`

**Проблема:** В SQL миграции нет Row Level Security (RLS) политик для таблицы.

**Файл:** `SQL design/source/06-file-finder-jobs.sql`

**Исправление:** Добавить RLS политики:
```sql
ALTER TABLE file_finder_jobs ENABLE ROW LEVEL SECURITY;

CREATE POLICY file_finder_jobs_workspace_isolation ON file_finder_jobs
    USING (workspace_id IN (
        SELECT wm.workspace_id FROM workspace_members wm 
        WHERE wm.user_id = auth.uid()
    ));
```

---

### 1.4 Потенциальная утечка через `tool_log.args`

**Проблема:** Аргументы инструментов (включая пути файлов, поисковые запросы) возвращаются в ответе. Это может раскрыть структуру репозитория.

**Оценка риска:** Низкий — данные видны только участникам workspace (после исправления IDOR).

**Рекомендация:** Оставить как есть, но зафиксировать в документации.

---

## 2. Проблемы качества кода

### 2.1 Устаревший `datetime.utcnow()` (Средний приоритет)

**Проблема:** Использование deprecated `datetime.utcnow()` вместо `datetime.now(timezone.utc)`.

**Файлы:**
- `backend/app/api/v1/routers/edge_file_finder.py`, строка 604
- `backend/app/db/models/task.py`, строки 31, 34

**Исправление:**
```python
# Было:
since = datetime.utcnow() - timedelta(days=days)
# Стало:
since = datetime.now(timezone.utc) - timedelta(days=days)
```

---

### 2.2 Импорт `fnmatch` внутри функции (Низкий приоритет)

**Проблема:** `import fnmatch` выполняется при каждом вызове `_execute_search_files_by_name`.

**Файл:** `backend/app/api/v1/routers/edge_file_finder.py`, строка 515

**Исправление:** Переместить импорт в начало файла.

---

### 2.3 Дублирование `import quote` (Низкий приоритет)

**Проблема:** `from urllib.parse import quote` импортируется и в начале файла (строка 8 в git_providers.py), и внутри функции `_execute_get_commit_details` (строка 757).

**Исправление:** Удалить дублирующий импорт внутри функции.

---

## 3. Проблемы надёжности

### 3.1 Отсутствует cleanup для "зависших" jobs (Средний приоритет)

**Проблема:** Jobs в статусе `pending` или `processing` могут зависнуть навсегда если:
- Background task упал с исключением
- Сервер перезагрузился во время выполнения

**Текущее поведение:** Такие jobs блокируют запуск новых для той же task.

**Исправление:** Добавить cleanup в `/start-file-finder`:
```python
# Помечаем stale jobs как failed
STALE_THRESHOLD_HOURS = 1
stale_cutoff = datetime.now(timezone.utc) - timedelta(hours=STALE_THRESHOLD_HOURS)

stale_jobs = await db.execute(
    select(FileFinderJob).where(
        FileFinderJob.status.in_(["pending", "processing"]),
        FileFinderJob.updated_at < stale_cutoff
    )
)
for stale_job in stale_jobs.scalars():
    stale_job.status = "failed"
    stale_job.error_message = "Job timed out after 1 hour"
    stale_job.completed_at = datetime.now(timezone.utc)
await db.commit()
```

---

### 3.2 Отсутствует `updated_at` в фоновой задаче при финальном сохранении

**Проблема:** При финальном сохранении результата не обновляется `updated_at` для некоторых путей.

**Файл:** `backend/app/api/v1/routers/edge_file_finder.py`, строки 1129-1165

**Текущий код частично покрывает это, но есть пути где `updated_at` не обновляется.**

**Рекомендация:** Проверить и добавить `job.updated_at = now` перед каждым `await db.commit()`.

---

## 4. Проверенные аспекты (OK)

| Аспект | Статус | Комментарий |
|--------|--------|-------------|
| Авторизация JWT | ✅ OK | Все эндпоинты проверяют токен |
| Rate limiting (30 мин cooldown) | ✅ OK | Реализовано корректно |
| Tool limit (60 итераций) | ✅ OK | Soft limit с fallback |
| Tool log trimming (100 записей) | ✅ OK | Предотвращает рост БД |
| max_depth clamping [1, 5] | ✅ OK | Защита от глубокой рекурсии |
| HTTP timeout (300s) | ✅ OK | Защита от зависания |
| 429 handling | ✅ OK | Rate limit от Git API обрабатывается |
| Дедупликация коммитов | ✅ OK | По SHA |
| flag_modified для JSONB | ✅ OK | Корректное обновление |
| Поиск по всем веткам | ✅ OK | Недавно добавлено |
| SHA в выводе инструментов | ✅ OK | Недавно добавлено |
| Индексы в БД | ✅ OK | Композитный индекс добавлен |

---

## 5. Итоговый список исправлений

| # | Приоритет | Файл | Исправление |
|---|-----------|------|-------------|
| 1 | КРИТИЧЕСКИЙ | edge_file_finder.py | Добавить проверку workspace_id в `/check-file-finder` |
| 2 | КРИТИЧЕСКИЙ | edge_file_finder.py | Добавить проверку workspace_id в `/check-active-file-finder` |
| 3 | ВЫСОКИЙ | 06-file-finder-jobs.sql | Добавить RLS политики |
| 4 | СРЕДНИЙ | edge_file_finder.py | Добавить cleanup для stale jobs |
| 5 | СРЕДНИЙ | edge_file_finder.py, task.py | Заменить `datetime.utcnow()` на `datetime.now(timezone.utc)` |
| 6 | НИЗКИЙ | edge_file_finder.py | Вынести `import fnmatch` в начало файла |
| 7 | НИЗКИЙ | edge_file_finder.py | Удалить дублирующий `import quote` |

---

## 6. Рекомендации после исправлений

1. **Добавить юнит-тесты** для:
   - Проверки IDOR (доступ к чужим jobs)
   - Cleanup stale jobs
   - Rate limiting

2. **Мониторинг:**
   - Добавить метрики для отслеживания зависших jobs
   - Логировать время выполнения каждого tool call

3. **Документация:**
   - Обновить README с описанием новых инструментов
   - Задокументировать системный промпт агента
