
# Добавление вызова estimate_task_from_commits при завершении задачи

## ✅ Статус: ВЫПОЛНЕНО

Функция `estimate_task_from_commits` теперь вызывается при завершении задачи в `update_task`.

## Изменения

### Файл: `backend/app/services/tasks.py`

Добавлен вызов `estimate_task_from_commits` при переходе статуса в `completed`:

```python
# When completing task
if status_value == "completed":
    if patch.get("completed_at") is None:
        patch["completed_at"] = now
    
    # Trigger time estimation from commits if enabled
    if task.estimate_on_completion and task.started_at:
        # Late import to avoid circular dependency
        from app.api.v1.routers.edge_estimate_task_completion import (
            estimate_task_from_commits,
        )
        
        try:
            estimated_hours, reasoning = await estimate_task_from_commits(
                db, task, patch["completed_at"]
            )
            if estimated_hours is not None:
                patch["estimated_hours"] = estimated_hours
        except Exception as e:
            # Log error but don't fail task completion
            import logging
            logging.getLogger(__name__).warning(
                f"Failed to estimate task hours: {e}"
            )
```

## Логика работы

```text
Сотрудник нажимает "Завершить"
           │
           ▼
   update_task вызывается
   с patch = {status: "completed"}
           │
           ▼
   ┌───────────────────────────────────────┐
   │ status == "completed"?                │
   │ estimate_on_completion == true?       │
   │ started_at не пуст?                   │
   └───────────────────────────────────────┘
           │
       Да  │  Нет → обычное завершение
           ▼
   estimate_task_from_commits()
           │
           ▼
   Собрать коммиты за период
   started_at → completed_at
           │
           ▼
   AI анализ: фильтрация + оценка
           │
           ▼
   Сохранить estimated_hours в task
           │
           ▼
   Задача завершена с оценкой
```

## Обработка ошибок

- Если оценка не удалась — задача всё равно завершится
- Ошибка логируется, но не блокирует пользователя
- `estimated_hours` останется пустым если AI не смог оценить
