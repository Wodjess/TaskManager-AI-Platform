
# План: Исправление оценки часов при загрузке файлов

## Проблема

При сдаче задачи через "Загрузить файлы напрямую" система не может оценить часы, потому что:

1. Файлы коммитятся в Git от имени **владельца GITLAB_TOKEN** (обычно администратор)
2. Функция `estimate_task_from_commits` ищет коммиты по **git_username исполнителя** (`task.assigned_to`)
3. Коммит от администратора не совпадает с username исполнителя → "No commits found in the task period"

```text
Исполнитель (user)          Администратор (admin)
    │                              │
    │  Загружает файлы             │
    └──────────────────────────────▶
                                   │
                             GitLab API
                             commit от admin
                                   │
                                   ▼
                           sha: fc9e30e1...
                           author: admin ◄──── НЕ СОВПАДАЕТ
                                   │
                                   ▼
                          estimate_task_from_commits()
                          ищет коммиты от: user ◄──── ИЩЕТ ЭТО
                                   │
                                   ▼
                          "No commits found"
```

## Решение

Для задач, сданных через file upload, **не использовать поиск коммитов по автору**, а напрямую использовать `commit_sha` из задачи.

---

## Этап 1: Модифицировать логику в edge_file_upload.py

### Изменение подхода к оценке

Вместо вызова `estimate_task_from_commits()` (которая ищет коммиты по автору), для file upload:

1. Использовать `task.commit_sha` — мы уже знаем какой коммит содержит файлы
2. Получить diff этого конкретного коммита
3. Передать в AI для оценки времени на основе содержимого загруженных файлов

### Файл: `backend/app/api/v1/routers/edge_file_upload.py`

Заменить блок вызова estimation (строки 367-382) на новую логику:

```python
# Trigger time estimation for file upload tasks
if task.estimate_on_completion and task.started_at:
    try:
        # For file uploads, we estimate based on the uploaded files content
        # rather than searching for commits by author
        await estimate_file_upload_task(
            db, 
            task, 
            files_info,  # Already extracted file contents
            task.started_at,
            now
        )
    except Exception as e:
        logging.getLogger(__name__).warning(
            f"Failed to estimate task hours for task {task_id}: {e}"
        )
```

---

## Этап 2: Создать специализированную функцию оценки для file upload

### Новая функция: `estimate_file_upload_task`

Добавить в `edge_file_upload.py` или вынести в отдельный модуль:

```python
async def estimate_file_upload_task(
    db: AsyncSession,
    task: Task,
    files_info: list[dict],  # [{filename, size, content}]
    started_at: datetime,
    completed_at: datetime,
) -> tuple[float | None, str | None]:
    """
    Estimate time for file upload tasks based on file contents.
    
    Unlike commit-based estimation, this uses the actual uploaded files
    since the commit is made by the system, not the assignee.
    """
    workspace_id = str(task.workspace_id)
    
    # Calculate elapsed time
    elapsed_hours = (completed_at - started_at).total_seconds() / 3600
    
    # Build prompt with file contents
    files_summary = []
    for f in files_info:
        files_summary.append(f"- {f['filename']} ({f['size']} байт)")
        files_summary.append(f"  Содержимое: {f['content'][:500]}...")
    
    prompt = f"""Оцени время выполнения задачи на основе загруженных файлов.

ЗАДАЧА:
Название: {task.title}
Описание: {task.description or 'Нет описания'}

ПЕРИОД РАБОТЫ:
Начало: {started_at.isoformat()}
Завершение: {completed_at.isoformat()}
Прошло времени: {elapsed_hours:.1f} часов

ЗАГРУЖЕННЫЕ ФАЙЛЫ:
{chr(10).join(files_summary)}

ТВОЯ ЗАДАЧА:
Оцени, сколько реально часов потребовалось на создание этих файлов/документов.
Учитывай сложность содержимого и объём работы.

Ответь в формате JSON:
{{
    "hours": <число>,
    "reasoning": "Объяснение оценки"
}}
"""

    client = AIClient(db)
    payload, _ = await client.chat_json(
        action_key="file_upload_estimation",
        workspace_id=workspace_id,
        messages=[
            {"role": "system", "content": "Ты эксперт по оценке трудозатрат."},
            {"role": "user", "content": prompt},
        ],
        max_tokens=2000,
    )
    
    hours = payload.get("hours")
    reasoning = payload.get("reasoning")
    
    if hours is not None:
        task.estimated_hours = float(hours)
        task.ai_reasoning_summary = {
            **task.ai_reasoning_summary or {},
            "estimation": {
                "hours": hours,
                "reasoning": reasoning,
                "method": "file_upload",
            }
        }
        await db.commit()
        logger.info(f"[FILE-UPLOAD] Task {task.id} estimated at {hours} hours")
    
    return hours, reasoning
```

---

## Альтернативный вариант: Расширить поиск коммитов

Если нужно сохранить единый подход к estimation, можно модифицировать `_collect_commits_for_period`:

1. Добавить параметр `include_commit_sha: str | None`
2. Если передан `include_commit_sha` — включить этот коммит независимо от автора
3. В `edge_file_upload.py` передавать `task.commit_sha`

Но первый вариант (специализированная функция) проще и логичнее для file upload сценария.

---

## Файлы для изменения

| Файл | Изменения |
|------|-----------|
| `backend/app/api/v1/routers/edge_file_upload.py` | Заменить вызов `estimate_task_from_commits` на новую функцию `estimate_file_upload_task` |

---

## Преимущества решения

1. **Логичность**: File upload оценивается по содержимому файлов, а не по коммитам
2. **Независимость**: Не зависит от того, кто владеет GITLAB_TOKEN
3. **Точность**: AI видит реальное содержимое файлов, а не только diff коммита
4. **Простота**: Не требует изменений в общей логике commit-based estimation
