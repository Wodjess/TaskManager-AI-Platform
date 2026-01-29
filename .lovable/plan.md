
# Добавление настройки рабочего времени для расчёта штрафов

## Цель

Заменить вкладку "Методичка" на "Рабочее время", где администратор сможет настроить рабочие часы (например, 12:00-20:00). Штрафы за просрочку будут считаться только в рамках рабочего времени.

## Пример работы

```text
Дедлайн: Понедельник, 18:00
Выполнено: Вторник, 14:00

Рабочее время: 12:00 — 20:00 (8 часов/день)

Просрочка в календарных часах: 20 часов
Просрочка в рабочих часах: 2ч (Пн 18:00-20:00) + 2ч (Вт 12:00-14:00) = 4 часа

Штраф: 5% × 4ч = 20% (вместо 100% при календарных)
```

## Изменения

### 1. База данных — `kpi_settings`

Добавить колонки:
- `work_start_hour` (INTEGER, default 12) — начало рабочего дня
- `work_end_hour` (INTEGER, default 20) — конец рабочего дня

**Файл:** `backend/app/db/models/kpi_setting.py`

```python
work_start_hour: Mapped[int] = mapped_column(Integer, default=12)
work_end_hour: Mapped[int] = mapped_column(Integer, default=20)
```

### 2. Схемы API

**Файл:** `backend/app/schemas/kpi_settings.py`

```python
class KPISettingsResponse(BaseModel):
    workspace_id: str
    hours_multiplier: float = Field(default=1.0)
    work_start_hour: int = Field(default=12)
    work_end_hour: int = Field(default=20)

class KPISettingsUpdateRequest(BaseModel):
    hours_multiplier: float = Field(..., gt=0)
    work_start_hour: int = Field(default=12, ge=0, le=23)
    work_end_hour: int = Field(default=20, ge=1, le=24)
```

### 3. API эндпоинт

**Файл:** `backend/app/api/v1/routers/kpi_settings.py`

Обновить GET и POST для работы с новыми полями.

### 4. Миграция SQL

**Новый файл:** `SQL design/source/09-kpi-working-hours.sql`

```sql
ALTER TABLE public.kpi_settings
ADD COLUMN IF NOT EXISTS work_start_hour INTEGER NOT NULL DEFAULT 12,
ADD COLUMN IF NOT EXISTS work_end_hour INTEGER NOT NULL DEFAULT 20;

COMMENT ON COLUMN public.kpi_settings.work_start_hour IS 
  'Start of working day (0-23), e.g. 12 = 12:00';
COMMENT ON COLUMN public.kpi_settings.work_end_hour IS 
  'End of working day (1-24), e.g. 20 = 20:00';
```

### 5. Фронтенд — замена вкладки

**Файл:** `src/components/AdminKPIContent.tsx`

#### 5.1 Добавить состояние для рабочего времени

```typescript
const [workStartHour, setWorkStartHour] = useState<number>(12);
const [workEndHour, setWorkEndHour] = useState<number>(20);
const [tempWorkStartHour, setTempWorkStartHour] = useState<string>('12');
const [tempWorkEndHour, setTempWorkEndHour] = useState<string>('20');
```

#### 5.2 Обновить `fetchSettings` для загрузки рабочего времени

```typescript
const fetchSettings = async () => {
  const response = await api.get<{
    hours_multiplier: number;
    work_start_hour: number;
    work_end_hour: number;
  }>(`/kpi-settings/${currentWorkspaceId}`);
  
  setHoursMultiplier(response.hours_multiplier ?? 1);
  setWorkStartHour(response.work_start_hour ?? 12);
  setWorkEndHour(response.work_end_hour ?? 20);
  // ... temp values
};
```

#### 5.3 Заменить TabsTrigger "Методичка" → "Рабочее время"

```diff
- <TabsTrigger value="knowledge-base">
-   <BookOpen className="w-4 h-4 mr-2" />
-   Методичка
- </TabsTrigger>
+ <TabsTrigger value="working-hours">
+   <Clock className="w-4 h-4 mr-2" />
+   Рабочее время
+ </TabsTrigger>
```

#### 5.4 Заменить TabsContent (удалить чат, добавить настройки)

```tsx
<TabsContent value="working-hours">
  <Card>
    <CardHeader>
      <CardTitle>Рабочее время</CardTitle>
      <CardDescription>
        Штрафы за просрочку задач начисляются только в рабочие часы
      </CardDescription>
    </CardHeader>
    <CardContent className="space-y-6">
      <div className="grid grid-cols-2 gap-6">
        <div className="space-y-2">
          <Label>Начало рабочего дня</Label>
          <Select 
            value={tempWorkStartHour} 
            onValueChange={setTempWorkStartHour}
          >
            {/* 0-23 часов */}
          </Select>
        </div>
        <div className="space-y-2">
          <Label>Конец рабочего дня</Label>
          <Select 
            value={tempWorkEndHour} 
            onValueChange={setTempWorkEndHour}
          >
            {/* 1-24 часов */}
          </Select>
        </div>
      </div>
      
      <div className="bg-muted/50 rounded-lg p-4">
        <p>Рабочий день: {workStartHour}:00 — {workEndHour}:00</p>
        <p>Продолжительность: {workEndHour - workStartHour} часов</p>
      </div>
      
      <Button onClick={saveWorkingHours}>Сохранить</Button>
    </CardContent>
  </Card>
</TabsContent>
```

#### 5.5 Изменить функцию расчёта штрафов

Текущая логика (строки 177-204) считает все часы:

```typescript
const overdueMs = completedAt.getTime() - deadline.getTime();
const overdueHours = overdueMs / (1000 * 60 * 60);
```

Новая логика будет считать только рабочие часы:

```typescript
const calculateWorkingHoursOverdue = (
  deadline: Date, 
  completedAt: Date,
  workStart: number,
  workEnd: number
): number => {
  let totalWorkingHours = 0;
  const current = new Date(deadline);
  
  while (current < completedAt) {
    const hour = current.getHours();
    
    // Если текущий час в рабочем диапазоне
    if (hour >= workStart && hour < workEnd) {
      totalWorkingHours += 1/60; // 1 минута
    }
    
    current.setMinutes(current.getMinutes() + 1);
  }
  
  return totalWorkingHours;
};
```

## Итог изменений

| Файл | Что меняется |
|------|--------------|
| `backend/app/db/models/kpi_setting.py` | +2 колонки: work_start_hour, work_end_hour |
| `backend/app/schemas/kpi_settings.py` | +2 поля в Request/Response |
| `backend/app/api/v1/routers/kpi_settings.py` | Обновить GET/POST |
| `SQL design/source/09-kpi-working-hours.sql` | Миграция ALTER TABLE |
| `src/components/AdminKPIContent.tsx` | Замена вкладки, новая логика расчёта |

## Визуализация интерфейса

```text
┌─────────────────────────────────────────────────────────────┐
│ Оценка Задач │ KPI сотрудников │ Балл │ Рабочее время     │
├─────────────────────────────────────────────────────────────┤
│                                                             │
│   Рабочее время                                            │
│   ─────────────                                            │
│   Штрафы за просрочку начисляются только в рабочие часы    │
│                                                             │
│   ┌─────────────────┐   ┌─────────────────┐                │
│   │ Начало дня      │   │ Конец дня       │                │
│   │ [12:00    ▼]    │   │ [20:00    ▼]    │                │
│   └─────────────────┘   └─────────────────┘                │
│                                                             │
│   ┌─────────────────────────────────────────────────────┐  │
│   │ Рабочий день: 12:00 — 20:00 (8 часов)              │  │
│   │                                                     │  │
│   │ Пример: Задача просрочена на 2 рабочих часа        │  │
│   │ Штраф: 5% × 2 = 10% от времени задачи             │  │
│   └─────────────────────────────────────────────────────┘  │
│                                                             │
│   [Сохранить]                                              │
│                                                             │
└─────────────────────────────────────────────────────────────┘
```
