
# План: Оценка времени выполнения задачи после сдачи

## Обзор

Заменяем кнопку "Оценить AI" на интеллектуальную систему оценки времени, которая анализирует реальные коммиты сотрудника между началом и завершением задачи.

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                          ТЕКУЩИЙ ПРОЦЕСС                                │
├─────────────────────────────────────────────────────────────────────────┤
│  [Начать] ──► Работа ──► [Завершить] ──► Админ нажимает "Оценить AI"   │
│                                          (оценка только по описанию)    │
└─────────────────────────────────────────────────────────────────────────┘
                                    ⬇
┌─────────────────────────────────────────────────────────────────────────┐
│                           НОВЫЙ ПРОЦЕСС                                 │
├─────────────────────────────────────────────────────────────────────────┤
│  [Начать]      Работа       [Завершить]                                │
│     │            │              │                                       │
│     ▼            │              ▼                                       │
│  started_at  коммиты    1) Собрать коммиты за период                   │
│  сохраняется  в Git     2) Отфильтровать нерелевантные                 │
│                         3) Вычесть нерабочее время                      │
│                         4) AI оценивает реальные часы                   │
│                         5) estimated_hours сохраняется                  │
└─────────────────────────────────────────────────────────────────────────┘
```

## Ключевые изменения

### 1. База данных — Таблица `tasks`

**Файл:** `backend/app/db/models/task.py`

Добавить новые поля:
```python
started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
estimate_on_completion: Mapped[bool] = mapped_column(Boolean, default=False)
```

**SQL миграция:** `SQL design/source/10-task-started-at.sql`
```sql
ALTER TABLE public.tasks
ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ,
ADD COLUMN IF NOT EXISTS estimate_on_completion BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN public.tasks.started_at IS 
  'Timestamp when task was moved to in_progress status';
COMMENT ON COLUMN public.tasks.estimate_on_completion IS 
  'If true, estimate hours from commits after task completion';
```

### 2. Схемы API

**Файл:** `backend/app/schemas/task.py`

Добавить поля в `TaskResponse`, `TaskUpdatePatch`, `TaskCreateRequest`:
```python
# TaskResponse
started_at: datetime | None = None
estimate_on_completion: bool | None = None

# TaskUpdatePatch
started_at: datetime | None = None
estimate_on_completion: bool | None = None

# TaskCreateRequest
estimate_on_completion: bool | None = None
```

### 3. Сервис задач — Автозаполнение при создании

**Файл:** `backend/app/services/tasks.py`

Изменить `create_task`:
```python
async def create_task(...) -> Task:
    # ... existing code ...
    
    # Определить значение estimate_on_completion по умолчанию
    estimate_on_completion = payload.get("estimate_on_completion")
    
    if estimate_on_completion is None and assigned_to:
        # Проверить auto_time_enabled у профиля
        profile_result = await db.execute(
            select(Profile).where(Profile.user_id == assigned_to)
        )
        profile = profile_result.scalars().first()
        
        # Если auto_time включен — выключить estimate_on_completion
        # Если auto_time выключен — включить estimate_on_completion
        if profile:
            estimate_on_completion = not profile.auto_time_enabled
        else:
            estimate_on_completion = True  # По умолчанию включено
    
    task = Task(
        # ... existing fields ...
        estimate_on_completion=estimate_on_completion or False,
    )
```

### 4. Логика смены статуса

**Файл:** `backend/app/services/tasks.py`

Изменить `update_task`:
```python
async def update_task(...) -> Task:
    # ... existing code ...
    
    now = datetime.now(timezone.utc)
    
    # При переходе в in_progress — записать started_at
    if "status" in patch:
        status_value = patch["status"]
        
        if status_value == "in_progress" and task.status != "in_progress":
            if task.started_at is None:
                patch["started_at"] = now
        
        if status_value == "completed":
            # ... existing completed logic ...
            
            # Если estimate_on_completion включен — запустить оценку
            if task.estimate_on_completion:
                await _estimate_task_from_commits(db, task, now)
    
    # ... rest of update logic ...
```

### 5. Новый эндпоинт — Оценка времени по коммитам

**Новый файл:** `backend/app/api/v1/routers/edge_estimate_task_completion.py`

```python
ACTION_KEY = "task_completion_estimation"

async def estimate_task_from_commits(
    db: AsyncSession,
    task: Task,
    completed_at: datetime,
) -> float | None:
    """
    Оценивает время выполнения задачи на основе коммитов.
    
    1. Получить started_at и completed_at
    2. Собрать все коммиты сотрудника за этот период
    3. Отфильтровать нерелевантные коммиты (AI)
    4. Определить нерабочее время (паузы > 45 мин)
    5. Вернуть estimated_hours
    """
    if not task.started_at or not task.assigned_to:
        return None
    
    # Получить профиль сотрудника
    profile = await db.get(Profile, task.assigned_to)
    if not profile or not profile.gitlab_username:
        return None
    
    git_username = profile.gitlab_username.lstrip("@")
    
    # Собрать коммиты за период started_at..completed_at
    git_service = GitProviderService(db)
    provider, projects = await git_service.list_projects_for_commit_hours(
        str(task.workspace_id)
    )
    
    commits = await _collect_commits_for_period(
        git_username,
        task.started_at,
        completed_at,
        provider,
        projects,
    )
    
    if not commits:
        # Нет коммитов — оставить estimated_hours пустым
        return None
    
    # AI анализ: фильтрация + оценка
    client = AIClient(db)
    result = await client.chat_json_payload(
        action_key=ACTION_KEY,
        workspace_id=task.workspace_id,
        messages=[
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": _build_prompt(task, commits)},
        ],
        max_tokens=8000,
    )
    
    return result.get("estimated_hours")
```

### 6. Промпт для AI

```python
SYSTEM_PROMPT = """Ты эксперт по анализу рабочего времени разработчиков.

Твоя задача:
1. Отфильтровать коммиты, которые НЕ относятся к описанию задачи
2. Определить периоды, когда разработчик не работал (паузы > 45 минут)
3. Оценить реальное время работы над задачей

Учитывай:
- Время между коммитами (паузы > 45 мин = перерыв)
- Сложность изменений в релевантных коммитах
- Качество кода (чем хуже код, тем быстрее он написан)
"""

def _build_prompt(task: Task, commits: list[CommitData]) -> str:
    return f"""
Описание задачи:
{task.description}

Период выполнения:
Начало: {task.started_at}
Завершение: {completed_at}
Общее время (wall clock): {total_hours} часов

Коммиты за этот период:
{commits_block}

Ответь в формате JSON:
{{
  "relevant_commits": ["sha1", "sha2"],  // SHA коммитов, относящихся к задаче
  "irrelevant_commits": ["sha3"],        // SHA нерелевантных коммитов
  "break_periods": [                     // Периоды перерывов
    {{"start": "...", "end": "...", "duration_hours": 1.5}}
  ],
  "estimated_hours": 4.5,                // Итоговая оценка
  "reasoning": "Объяснение оценки"
}}
"""
```

### 7. Модели — Замена "Оценка задач" на новый action_key

**Файл:** `src/components/ModelsTab.tsx`

Заменить:
```typescript
// Было
{
  action_key: "task_hours_estimation",
  action_name: "Оценка задач",
  default_model: "gpt-5-mini",
  default_provider: "openai"
}

// Стало
{
  action_key: "task_completion_estimation",
  action_name: "Оценка времени выполнения задачи",
  default_model: "gpt-5.1-codex-max",
  default_provider: "openai"
}
```

### 8. Фронтенд — TaskCard

**Файл:** `src/components/TaskCard.tsx`

При нажатии "Начать":
```typescript
const handleStartClick = async () => {
  // Текущий код отправляет status: 'in_progress'
  // Бэкенд автоматически заполнит started_at
  onStatusChange?.(task.id, 'in_progress');
};
```

При успешном завершении — бэкенд автоматически оценивает часы.

### 9. Фронтенд — AdminKPIContent

**Файл:** `src/components/AdminKPIContent.tsx`

Изменения во вкладке "Оценка задач":

1. **Удалить кнопку "Оценить AI"** для каждой задачи
2. **Добавить чекбокс** в таблице задач:
   ```tsx
   <TableCell>
     <Checkbox 
       checked={task.estimate_on_completion} 
       onCheckedChange={(checked) => toggleEstimateOnCompletion(task.id, checked)}
     />
   </TableCell>
   ```

3. **Удалить функцию `estimateTask`** и `estimateAllTasks`

4. **Добавить функцию `toggleEstimateOnCompletion`**:
   ```typescript
   const toggleEstimateOnCompletion = async (taskId: string, enabled: boolean) => {
     await api.post('/tasks/update', {
       workspace_uuid: currentWorkspaceId,
       task_id: taskId,
       patch: { estimate_on_completion: enabled }
     });
     // refresh tasks
   };
   ```

### 10. Фронтенд — CreateTaskDialog

**Файл:** `src/components/CreateTaskDialog.tsx` (или где создаётся задача)

Добавить логику: при выборе сотрудника показать/скрыть чекбокс:
```tsx
// Если у сотрудника auto_time_enabled = true, чекбокс скрыт/выключен
// Если auto_time_enabled = false, чекбокс по умолчанию включен
```

## Технические детали

### Сбор коммитов за период (не за день)

Адаптировать `_collect_user_commits` из `edge_estimate_commit_hours.py`:
```python
async def _collect_commits_for_period(
    git_username: str,
    start_time: datetime,
    end_time: datetime,
    provider: GitProviderConfig,
    projects: list[dict],
) -> list[CommitData]:
    # Аналогично _collect_user_commits, но с фильтром по временному диапазону
    # вместо конкретной даты
```

### Fallback при отсутствии started_at

Если сотрудник забыл нажать "Начать":
```python
if task.started_at is None and commits:
    # Использовать время первого коммита как started_at
    task.started_at = commits[0].timestamp
```

### Fallback при отсутствии коммитов

Если коммитов нет:
```python
if not commits:
    # Оставить estimated_hours = None (или весь период started_at..completed_at)
    return None
```

## Итог изменений

| Файл | Что меняется |
|------|--------------|
| `backend/app/db/models/task.py` | +started_at, +estimate_on_completion |
| `backend/app/schemas/task.py` | Обновить схемы |
| `backend/app/services/tasks.py` | Логика started_at и авто-оценки |
| `backend/app/api/v1/routers/edge_estimate_task_completion.py` | Новый эндпоинт |
| `SQL design/source/10-task-started-at.sql` | Миграция |
| `src/components/ModelsTab.tsx` | Заменить action_key |
| `src/components/AdminKPIContent.tsx` | Убрать "Оценить AI", добавить чекбокс |
| `src/components/CreateTaskDialog.tsx` | Логика auto_time → estimate_on_completion |
| `src/pages/Tasks.tsx` | Без изменений (started_at на бэкенде) |

## Визуализация UI

### Вкладка "Оценка задач" (после изменений)

```text
┌──────────────────────────────────────────────────────────────────────────┐
│ Задача              │ Исполнитель │ Часы │ Оценить после │ Статус      │
├──────────────────────────────────────────────────────────────────────────┤
│ Добавить API        │ Иванов      │ 3.5  │    [✓]        │ В работе    │
│ Исправить баг       │ Петров      │ —    │    [ ]        │ Ожидает     │
│ Рефакторинг модуля  │ Сидоров     │ 6.0  │    [✓]        │ Выполнено   │
└──────────────────────────────────────────────────────────────────────────┘

* Петров имеет включённое "Авто время" → чекбокс выключен по умолчанию
* Для Иванова и Сидорова "Авто время" выключено → чекбокс включён
```
