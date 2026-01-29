
# План исправления кнопки "Оценить AI"

## Суть проблемы

Кнопка "Оценить AI" не работает из-за несоответствия имён полей между фронтендом и бэкендом.

### Что отправляет фронтенд сейчас:
```javascript
{
  title: task.title,        // ❌ Бэкенд не использует это поле
  description: task.description, // ❌ Неправильное имя поля
  taskId: task.id,          // ✅ Правильно
  // workspaceId — отсутствует! ❌
}
```

### Что ожидает бэкенд:
```javascript
{
  taskDescription: "...",   // Обязательное поле
  taskId: "...",
  workspaceId: "..."        // Нужен для получения API ключей
}
```

---

## Решение

### Файл: `src/components/AdminKPIContent.tsx`

**Строки ~447-451**: Изменить вызов API в функции `estimateTask`:

**Было:**
```typescript
const data = await api.post<{ hours: number }>('/edge/estimate-task-hours', {
  title: task.title,
  description: task.description,
  taskId: task.id,
});
```

**Станет:**
```typescript
const data = await api.post<{ hours: number }>('/edge/estimate-task-hours', {
  taskDescription: task.description,
  taskId: task.id,
  workspaceId: currentWorkspaceId,
});
```

---

## Дополнительное улучшение

Добавить проверку на наличие описания задачи перед вызовом API, чтобы показывать понятную ошибку пользователю:

```typescript
const estimateTask = async (task: Task) => {
  if (!currentWorkspaceId) return;
  
  // Проверка на наличие описания
  if (!task.description) {
    toast({
      variant: "destructive",
      title: "Ошибка",
      description: "У задачи отсутствует описание. Добавьте описание для оценки.",
    });
    return;
  }
  
  setEstimatingTaskId(task.id);
  // ... остальной код
};
```

---

## Итог изменений

| Что изменится | Файл | Строки |
|---------------|------|--------|
| Исправление имён полей API | `AdminKPIContent.tsx` | ~447-451 |
| Добавление проверки описания | `AdminKPIContent.tsx` | ~437-440 |

После этих изменений кнопка "Оценить AI" будет работать корректно.
