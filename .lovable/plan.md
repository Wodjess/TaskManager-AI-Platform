

# План: 5-минутный таймер для обновления задачи после успешной проверки

## Проблема

Если пользователь после успешной проверки не нажмёт "Закрыть", а:
- Закроет вкладку браузера
- Оставит диалог открытым и уйдёт

...то список задач во фронтенде не обновится (хотя в базе данных статус уже `completed`).

## Решение

Добавить 5-минутный таймер как fallback:
1. При успешной проверке - запускаем таймер на 5 минут
2. При закрытии диалога - очищаем таймер и обновляем сразу
3. Когда таймер срабатывает - обновляем задачу автоматически (даже если диалог открыт)

**Важно:** Если пользователь закроет вкладку - это не проблема, потому что бэкенд уже обновил статус в базе. При следующем открытии страницы задача будет в правильном статусе.

## Изменения

### Файл: `src/components/TaskCard.tsx`

**1. Добавить импорт `useEffect` и `useRef`:**
```typescript
import { useState, useEffect, useRef } from 'react';
```

**2. Добавить ref для таймера:**
```typescript
const refreshTimerRef = useRef<NodeJS.Timeout | null>(null);
```

**3. Добавить функцию для обновления задачи (вынести общую логику):**
```typescript
const refreshTaskData = async () => {
  const workspaceId = parseAccessToken()?.workspace_id;
  if (!workspaceId) return;
  
  try {
    const updatedTask = await api.post<Task>('/tasks/get', {
      workspace_uuid: workspaceId,
      task_id: task.id,
    });

    if (updatedTask) {
      if (onTaskUpdated) {
        onTaskUpdated(updatedTask);
      } else if (onStatusChange) {
        const newStatus = updatedTask.status as 'pending' | 'in_progress' | 'completed';
        onStatusChange(task.id, newStatus);
      }
    }
  } catch (error) {
    console.error('Failed to refresh task:', error);
  }
};
```

**4. Изменить `handleCommitVerificationSuccess`:**
```typescript
const handleCommitVerificationSuccess = () => {
  setShouldRefreshTaskOnClose(true);
  
  // Start 5-minute fallback timer to update task even if dialog stays open
  if (refreshTimerRef.current) {
    clearTimeout(refreshTimerRef.current);
  }
  refreshTimerRef.current = setTimeout(() => {
    setShouldRefreshTaskOnClose(false);
    refreshTaskData();
  }, 5 * 60 * 1000); // 5 minutes
};
```

**5. Изменить `handleDialogClose`:**
```typescript
const handleDialogClose = async (open: boolean) => {
  setCommitSelectorOpen(open);
  
  if (!open) {
    setActiveJobData(null);
    
    // Clear fallback timer since user closed dialog manually
    if (refreshTimerRef.current) {
      clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
    
    if (shouldRefreshTaskOnClose) {
      setShouldRefreshTaskOnClose(false);
      await refreshTaskData();
    }
  }
};
```

**6. Добавить cleanup при размонтировании:**
```typescript
useEffect(() => {
  return () => {
    if (refreshTimerRef.current) {
      clearTimeout(refreshTimerRef.current);
    }
  };
}, []);
```

## Логика работы

```text
Сценарий 1: Пользователь нажимает "Закрыть"
1. Успешная проверка → таймер запущен на 5 мин
2. Пользователь читает отчёт
3. Нажимает "Закрыть"
4. handleDialogClose: очищает таймер, сразу обновляет задачу
5. Задача перемещается в "Выполненные" ✅

Сценарий 2: Пользователь оставил диалог открытым
1. Успешная проверка → таймер запущен на 5 мин
2. Пользователь ушёл делать другие дела
3. Через 5 минут: таймер срабатывает, задача обновляется
4. Задача перемещается в "Выполненные" (диалог закроется т.к. TaskCard размонтируется)

Сценарий 3: Пользователь закрыл вкладку
1. Успешная проверка → бэкенд уже обновил статус в БД
2. Пользователь закрыл вкладку
3. При следующем открытии: задача уже в статусе "completed" ✅
```

## Затронутые файлы

| Файл | Изменение |
|------|-----------|
| `src/components/TaskCard.tsx` | Добавить 5-минутный таймер и cleanup |

