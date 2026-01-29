
# Добавление вызова estimate_task_from_commits при завершении задачи

## Проблема

Функция `estimate_task_from_commits` реализована в `edge_estimate_task_completion.py` (строки 584-648), но **не вызывается** при завершении задачи в `update_task` (строки 176-246 в `tasks.py`).

## Решение

Добавить вызов оценки при переходе статуса в `completed`, если у задачи включен флаг `estimate_on_completion`.

## Изменения

### Файл: `backend/app/services/tasks.py`

#### 1. Добавить импорт функции (строка ~20)

```python
# Отложенный импорт внутри функции для избежания циклических зависимостей
```

#### 2. Изменить `update_task` (строки 233-238)

**Было:**
```python
# When completing task
if status_value == "completed":
    if patch.get("completed_at") is None:
        patch["completed_at"] = now
else:
    if "completed_at" not in patch:
        patch["completed_at"] = None
```

**Станет:**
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
else:
    if "completed_at" not in patch:
        patch["completed_at"] = None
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

## Тестовые сценарии

| Сценарий | Ожидаемый результат |
|----------|---------------------|
| `estimate_on_completion=true`, `started_at` есть, коммиты есть | estimated_hours заполнен |
| `estimate_on_completion=true`, `started_at` пуст | Пропуск оценки, задача завершена |
| `estimate_on_completion=false` | Пропуск оценки, задача завершена |
| AI вернул ошибку | Задача завершена, estimated_hours=null |
| Нет коммитов | Задача завершена, estimated_hours=null |
