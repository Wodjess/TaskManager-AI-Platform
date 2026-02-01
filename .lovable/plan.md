
# План: Редизайн окна "Создать задачу" в Creation Space

## Текущие проблемы
- Разная высота элементов, непоследовательные стили
- Нелогичное расположение кнопок
- Элементы выходят за границы
- Нет возможности быстро изменить приоритет и дедлайн из интерфейса

## Новый дизайн

### Структура карточки подтверждения задачи

```text
┌─────────────────────────────────────────────────────────────────────┐
│  ✓ Создать задачу?                                                  │
├─────────────────────────────────────────────────────────────────────┤
│                                                                     │
│  Название                                                           │
│  ┌─────────────────────────────────────────────────────────────┐   │
│  │ Реализовать авторизацию через OAuth                         │   │
│  └─────────────────────────────────────────────────────────────┘   │
│                                                                     │
│  ┌────────────────┐ ┌────────────────┐ ┌────────────────────────┐  │
│  │ Исполнитель    │ │ Должность      │ │ Дедлайн                │  │
│  │ Иван Иванов    │ │ [Frontend Dev] │ │ [📅 Выбрать дату...  ]│  │
│  └────────────────┘ └────────────────┘ └────────────────────────┘  │
│                                                                     │
│  Приоритет                                                          │
│  ◀────────────────────●────────────────────▶  [5/10]               │
│  Низкий           Средний            Высокий                       │
│                                                                     │
│  Описание                                                           │
│  ┌─────────────────────────────────────────────────────────────┐   │
│  │ ## Цель                                                     │   │
│  │ Реализовать OAuth авторизацию...                           │   │
│  │ ...                                                        │   │
│  └─────────────────────────────────────────────────────────────┘   │
│                                                                     │
├─────────────────────────────────────────────────────────────────────┤
│                                    [Изменить]  [✓ Создать задачу]  │
└─────────────────────────────────────────────────────────────────────┘
```

## Ключевые изменения

### Frontend (AdminCreationSpace.tsx)

1. **Редизайн TaskConfirmationCard**:
   - Добавить локальные state для `editablePriority` и `editableDeadline`
   - Заменить статичный текст приоритета на интерактивный Slider
   - Заменить статичный текст дедлайна на DatePicker (Popover + Calendar)
   - Выровнять все элементы в единую сетку
   - Переместить дедлайн справа от должности
   - Показывать пустое поле если дедлайн не установлен
   - Унифицировать стили всех полей

2. **Изменение handleConfirmTask**:
   - Передавать `priority` и `deadline` из локального state карточки
   - Обновить API вызов с новыми параметрами

### Backend

3. **Обновить ConfirmTaskRequest** (edge_creation_space.py):
   - Добавить опциональные поля `priority: int | None` и `deadline: str | None`

4. **Обновить confirm_task_creation** (edge_creation_space.py):
   - Использовать переданные `priority`/`deadline` если указаны
   - Fallback к значениям из preview если не переданы

## Технические детали

### Новые импорты в AdminCreationSpace.tsx
```typescript
import { Slider } from '@/components/ui/slider';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';
import { CalendarIcon } from 'lucide-react';
import { format } from 'date-fns';
import { ru } from 'date-fns/locale';
```

### Обновлённый TaskConfirmationCardProps
```typescript
interface TaskConfirmationCardProps {
  confirmation: TaskConfirmation;
  onConfirm: (priority: number, deadline: string | null) => void;  // Изменено
  onEdit: () => void;
  onRequestRedo: () => void;
  isLoading: boolean;
}
```

### Структура Slider для приоритета
```typescript
<Slider
  value={[editablePriority]}
  onValueChange={(v) => setEditablePriority(v[0])}
  min={1}
  max={10}
  step={1}
  className="flex-1"
/>
<span className="w-12 text-right font-medium">{editablePriority}/10</span>
```

### Структура DatePicker для дедлайна
```typescript
<Popover>
  <PopoverTrigger asChild>
    <Button variant="outline" className="w-full justify-start">
      <CalendarIcon className="mr-2 h-4 w-4" />
      {editableDeadline ? format(editableDeadline, 'PPP', { locale: ru }) : 'Не установлен'}
    </Button>
  </PopoverTrigger>
  <PopoverContent className="w-auto p-0">
    <Calendar
      mode="single"
      selected={editableDeadline}
      onSelect={setEditableDeadline}
      className="pointer-events-auto"
    />
  </PopoverContent>
</Popover>
```

### Изменения в Backend Schema
```python
class ConfirmTaskRequest(BaseModel):
    confirmation_id: str
    workspace_id: str | None = None
    priority: int | None = None      # Новое
    deadline: str | None = None       # Новое
```

### Изменения в Backend Endpoint
```python
# Использовать переданные значения или fallback к preview
final_priority = payload.priority if payload.priority is not None else preview.get("priority", 5)
final_deadline = payload.deadline if payload.deadline else preview.get("deadline")
```

## Порядок реализации

1. Backend: Обновить `ConfirmTaskRequest` schema
2. Backend: Обновить `confirm_task_creation` endpoint  
3. Frontend: Обновить интерфейс `TaskConfirmationCard` с редактируемыми полями
4. Frontend: Обновить `handleConfirmTask` для передачи параметров
5. Frontend: Выровнять стили и исправить layout
