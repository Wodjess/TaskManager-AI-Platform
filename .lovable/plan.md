
# План: Исправление автозакрытия диалога при успешной проверке

## Проблема

При успешной проверке задачи экран результата сразу закрывается, не давая пользователю прочитать отчёт агента.

Причина:
1. В `pollFileFinderStatus` после успешной проверки вызывается `setStep('result')`, затем сразу `onSuccess()`
2. `onSuccess` -> `handleCommitVerificationSuccess` в TaskCard.tsx
3. `handleCommitVerificationSuccess` вызывает `setCommitSelectorOpen(false)` на строке 204
4. Диалог закрывается мгновенно

## Решение

Убрать закрытие диалога из `handleCommitVerificationSuccess`. Пользователь должен сам закрыть диалог кнопкой "Закрыть" после просмотра результата.

Это соответствует комментарию в коде (строка 179):
```typescript
// Result window never auto-closes - user must click Close button
```

## Изменения

### Файл: `src/components/TaskCard.tsx`

**Изменить функцию `handleCommitVerificationSuccess` (строки 185-205):**

До:
```typescript
const handleCommitVerificationSuccess = async () => {
  // Reload task from database to get updated verification_history
  const workspaceId = parseAccessToken()?.workspace_id;
  if (!workspaceId) {
    return;
  }
  const updatedTask = await api.post<Task>('/tasks/get', {
    workspace_uuid: workspaceId,
    task_id: task.id,
  });

  if (updatedTask && onStatusChange) {
    const newStatus = updatedTask.status as 'pending' | 'in_progress' | 'completed';
    onStatusChange(task.id, newStatus);
  }
  
  // Force re-render by closing and reopening if needed
  setCommitSelectorOpen(false);  // ← ЭТО ЗАКРЫВАЕТ ДИАЛОГ
};
```

После:
```typescript
const handleCommitVerificationSuccess = async () => {
  // Reload task from database to get updated verification_history
  const workspaceId = parseAccessToken()?.workspace_id;
  if (!workspaceId) {
    return;
  }
  const updatedTask = await api.post<Task>('/tasks/get', {
    workspace_uuid: workspaceId,
    task_id: task.id,
  });

  if (updatedTask && onStatusChange) {
    const newStatus = updatedTask.status as 'pending' | 'in_progress' | 'completed';
    onStatusChange(task.id, newStatus);
  }
  
  // Don't close dialog - let user read the result and close manually
  // Dialog will be closed when user clicks "Закрыть" button
};
```

## Логика работы после исправления

```text
Успешная проверка:
1. File Finder завершает работу с confidence >= 75
2. setStep('result') - показывает экран результата
3. onSuccess() вызывается
4. handleCommitVerificationSuccess обновляет данные задачи
5. Диалог остаётся открытым ✅
6. Пользователь читает отчёт агента
7. Пользователь нажимает "Закрыть"
8. Диалог закрывается
```

## Затронутые файлы

| Файл | Изменение |
|------|-----------|
| `src/components/TaskCard.tsx` | Убрать `setCommitSelectorOpen(false)` из `handleCommitVerificationSuccess` |

## Преимущества

1. **Пользователь видит результат** - может прочитать отчёт агента полностью
2. **Консистентность** - соответствует поведению для неуспешных проверок
3. **Минимальное изменение** - удаление одной строки кода
