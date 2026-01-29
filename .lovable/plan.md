
# План: Исправление отсутствия оценки задачи из-за отсутствия gitlab_username

## Диагноз проблемы

Оценка задачи (`estimate_on_completion`) не срабатывает, потому что у работника **не настроен `gitlab_username`** в профиле.

**Важно понимать:**
- `username` — логин пользователя в системе (например `@Administrator`)
- `gitlab_username` — отдельное поле для Git (GitLab/GitHub) имени пользователя

Код проверяет `profile.gitlab_username`, а не `profile.username`.

---

## Решение: Фоллбэк на username если gitlab_username не задан

### Изменение 1: Добавить фоллбэк в функции оценки

**Файл:** `backend/app/api/v1/routers/edge_estimate_task_completion.py`

```python
# Строки 603-606, было:
if not profile or not profile.gitlab_username:
    return None, "Assignee has no git username configured"

git_username = profile.gitlab_username.lstrip("@")

# Станет:
if not profile:
    return None, "Assignee profile not found"

# Fallback to username if gitlab_username is not set
raw_git_username = profile.gitlab_username or profile.username
if not raw_git_username:
    return None, "Assignee has no git username configured (neither gitlab_username nor username)"

git_username = raw_git_username.lstrip("@")
```

### Изменение 2: Добавить логирование причины неудачи

**Файл:** `backend/app/services/tasks.py`

Добавить логирование когда `estimated_hours` равен `None`:

```python
# После строки 258, добавить:
else:
    logger.warning(
        f"Task {task.id} estimation returned None: {reasoning}"
    )
```

### Изменение 3: (Опционально) Показать предупреждение в UI

**Файл:** `src/components/AdminKPIContent.tsx`

Добавить индикатор если задача завершена с `estimate_on_completion=true`, но `estimated_hours` пустой.

---

## Альтернативный вариант

Вместо фоллбэка можно автоматически копировать `username` в `gitlab_username` при создании профиля или при включении `estimate_on_completion` флага.

---

## Рекомендуемый порядок изменений

1. **Добавить фоллбэк на username** — немедленно исправит проблему
2. **Добавить логирование reasoning** — для диагностики будущих проблем
3. **(Опционально)** UI-индикатор — визуально покажет проблемы с оценкой
