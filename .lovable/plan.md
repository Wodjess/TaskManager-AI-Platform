
# План: Унификация вызова estimate_task_from_commits во всех методах сдачи задач

## Проблема

Логика автоматической оценки времени (`estimate_task_from_commits`) вызывается **только** при ручном методе сдачи "Найду коммит сам", потому что он использует `update_task` из сервисного слоя.

Методы "Пусть AI найдет" и "Загрузить файлы" **напрямую** изменяют ORM-модель задачи в background-функциях, обходя `update_task` и не вызывая оценку:

| Метод сдачи | Где обновляется статус | Оценка вызывается? |
|-------------|----------------------|-------------------|
| Найду коммит сам | `tasks.py` → `update_task()` | Да |
| Пусть AI найдет | `edge_file_finder.py` → `_run_file_finder_job()` (строка 1332) | **Нет** |
| Загрузить файлы | `edge_file_upload.py` → `_run_file_upload_verification()` (строка 353) | **Нет** |

## Решение

Добавить вызов `estimate_task_from_commits` в обе background-функции с теми же условиями:
- `task.estimate_on_completion == True`
- `task.started_at is not None`

---

## Изменение 1: edge_file_finder.py

### Файл: `backend/app/api/v1/routers/edge_file_finder.py`
### Место: функция `_run_file_finder_job()`, строки 1329-1343

**Было:**
```python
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
```

**Станет:**
```python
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
    
    # Trigger time estimation from commits if enabled
    if task.estimate_on_completion and task.started_at:
        try:
            from app.api.v1.routers.edge_estimate_task_completion import (
                estimate_task_from_commits,
            )
            estimated_hours, reasoning = await estimate_task_from_commits(
                db, task, now
            )
            if estimated_hours is not None:
                task.estimated_hours = estimated_hours
                print(f"[FILE-FINDER] Task {job.task_id} estimated at {estimated_hours} hours", flush=True)
        except Exception as e:
            import logging
            logging.getLogger(__name__).warning(
                f"Failed to estimate task hours for task {job.task_id}: {e}"
            )

await db.commit()
```

---

## Изменение 2: edge_file_upload.py

### Файл: `backend/app/api/v1/routers/edge_file_upload.py`
### Место: функция `_run_file_upload_verification()`, строки 351-364

**Было:**
```python
if passed and confidence >= 75:
    task.code_review_passed = True
    task.status = "completed"
    task.completed_at = now
    task.updated_at = now
    task.github_repo = repo_name
    task.commit_sha = commit_sha
    task.ai_reasoning_summary = {
        "type": "file_upload",
        "feedback": feedback,
        "confidence": confidence,
        "files": [f["filename"] for f in files_content],
    }
    print(f"[FILE-UPLOAD] Task {task_id} marked as completed", flush=True)

await db.commit()
```

**Станет:**
```python
if passed and confidence >= 75:
    task.code_review_passed = True
    task.status = "completed"
    task.completed_at = now
    task.updated_at = now
    task.github_repo = repo_name
    task.commit_sha = commit_sha
    task.ai_reasoning_summary = {
        "type": "file_upload",
        "feedback": feedback,
        "confidence": confidence,
        "files": [f["filename"] for f in files_content],
    }
    print(f"[FILE-UPLOAD] Task {task_id} marked as completed", flush=True)
    
    # Trigger time estimation from commits if enabled
    if task.estimate_on_completion and task.started_at:
        try:
            from app.api.v1.routers.edge_estimate_task_completion import (
                estimate_task_from_commits,
            )
            estimated_hours, reasoning = await estimate_task_from_commits(
                db, task, now
            )
            if estimated_hours is not None:
                task.estimated_hours = estimated_hours
                print(f"[FILE-UPLOAD] Task {task_id} estimated at {estimated_hours} hours", flush=True)
        except Exception as e:
            import logging
            logging.getLogger(__name__).warning(
                f"Failed to estimate task hours for task {task_id}: {e}"
            )

await db.commit()
```

---

## Логика работы после изменений

```text
Сотрудник сдаёт задачу любым методом
           │
           ▼
   ┌───────────────────────────────────────┐
   │ 1. Найду коммит сам                   │ → update_task() → estimate_task_from_commits ✓
   │ 2. Пусть AI найдет                    │ → _run_file_finder_job() → estimate_task_from_commits ✓
   │ 3. Загрузить файлы                    │ → _run_file_upload_verification() → estimate_task_from_commits ✓
   └───────────────────────────────────────┘
           │
           ▼
   Все 3 метода:
   - Проверяют estimate_on_completion
   - Проверяют started_at
   - Вызывают estimate_task_from_commits
   - Сохраняют estimated_hours
```

---

## Условия вызова оценки (одинаковые везде)

| Условие | Описание |
|---------|----------|
| `task.estimate_on_completion == True` | Флаг включён администратором |
| `task.started_at is not None` | Задача была в статусе "В работе" |
| Успешное завершение | Для AI-методов: `confidence >= 75` и `passed == True` |

---

## Обработка ошибок

- Если `estimate_task_from_commits` упадёт — задача всё равно завершится
- Ошибка логируется с уровнем `warning`
- `estimated_hours` останется `NULL` если оценка не удалась
- Не блокирует основной флоу сдачи задачи

---

## Тестирование

### Сценарий 1: AI-поиск с включённой оценкой
1. Создать задачу с `estimate_on_completion = true`
2. Назначить сотруднику с Git-активностью
3. Перевести в "В работе" (установится `started_at`)
4. Сдать через "Пусть AI найдет"
5. Проверить: `estimated_hours` заполнен в списке задач

### Сценарий 2: Загрузка файлов с включённой оценкой
1. Создать задачу с `estimate_on_completion = true`
2. Перевести в "В работе"
3. Сдать через "Загрузить файлы"
4. Проверить: `estimated_hours` заполнен

### Сценарий 3: Ручной выбор коммита (регрессия)
1. Создать задачу с `estimate_on_completion = true`
2. Перевести в "В работе"
3. Сдать через "Найду коммит сам"
4. Проверить: `estimated_hours` заполнен (уже работает)

### Сценарий 4: Без started_at
1. Создать задачу с `estimate_on_completion = true`
2. **Не переводить** в "В работе" (оставить pending)
3. Сдать любым методом
4. Проверить: `estimated_hours` пуст (пропуск оценки)

