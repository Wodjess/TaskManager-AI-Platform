
# План: Выбор месяца и переключатель "Считать зарплату"

## Обзор изменений

### 1. Выбор месяца для исторических данных
Добавить селектор месяца, чтобы администратор мог просматривать зарплаты за любой прошлый месяц.

### 2. Переключатель "Считать зарплату?"
Добавить настройку в KPI Settings, которая при отключении скрывает все данные о деньгах и показывает только часы.

---

## Детали реализации

### Backend: Новое поле в kpi_settings

**Файл:** `backend/app/db/models/kpi_setting.py`

Добавить колонку:
```python
show_salary: Mapped[bool] = mapped_column(Boolean, default=True)
```

**Файл:** `backend/app/schemas/kpi_settings.py`

Обновить схемы:
```python
class KPISettingsResponse(BaseModel):
    workspace_id: str
    hours_multiplier: float = Field(default=1.0)
    work_start_hour: int = Field(default=12)
    work_end_hour: int = Field(default=20)
    show_salary: bool = Field(default=True)  # Новое поле


class KPISettingsUpdateRequest(BaseModel):
    hours_multiplier: float = Field(..., gt=0)
    work_start_hour: int = Field(default=12, ge=0, le=23)
    work_end_hour: int = Field(default=20, ge=1, le=24)
    show_salary: bool = Field(default=True)  # Новое поле
```

**Файл:** `backend/app/api/v1/routers/kpi_settings.py`

Обновить GET и POST эндпоинты для обработки нового поля.

---

### Frontend: AdminKPIContent.tsx

#### 1. Селектор месяца

Добавить состояние:
```typescript
const [selectedMonth, setSelectedMonth] = useState<Date>(new Date());
```

Добавить компонент выбора месяца в заголовок вкладки "KPI сотрудников":
```
┌──────────────────────────────────────────────────────────┐
│ KPI сотрудников                                          │
│ Ожидаемые зарплаты за [◄] Январь 2026 [►]               │
├──────────────────────────────────────────────────────────┤
│ Таблица с данными...                                     │
└──────────────────────────────────────────────────────────┘
```

Обновить логику фильтрации в `fetchEmployeeKPIs` и `fetchEmployeeTasks`:
```typescript
// Использовать selectedMonth вместо текущей даты
const monthStart = new Date(selectedMonth.getFullYear(), selectedMonth.getMonth(), 1);
const monthEnd = new Date(selectedMonth.getFullYear(), selectedMonth.getMonth() + 1, 0, 23, 59, 59);
```

#### 2. Переключатель "Считать зарплату?"

Добавить состояние:
```typescript
const [showSalary, setShowSalary] = useState<boolean>(true);
```

Добавить на вкладку "Рабочее время" (или создать новую вкладку "Настройки KPI"):
```
┌──────────────────────────────────────────────────────────┐
│ Настройки KPI                                            │
├──────────────────────────────────────────────────────────┤
│ Считать зарплату?  [═══●] Вкл                            │
│                                                          │
│ Когда отключено, в KPI отображаются только часы          │
│ работы без денежных расчётов.                            │
└──────────────────────────────────────────────────────────┘
```

Условный рендеринг в таблице KPI:
```typescript
// Когда showSalary = true (по умолчанию)
<TableHead>Базовая ЗП</TableHead>
<TableHead>Стоимость часа</TableHead>
<TableHead>Ожидаемая ЗП</TableHead>

// Когда showSalary = false
// Эти колонки скрываются, остаются только:
<TableHead>Сотрудник</TableHead>
<TableHead>Выполнено задач</TableHead>
<TableHead>Часов отработано</TableHead>
```

---

### Frontend: UserKPIContent.tsx

Условный рендеринг для обычных сотрудников:

```typescript
// Получить showSalary из настроек
const [showSalary, setShowSalary] = useState<boolean>(true);

// Скрыть карточку "Расчёт зарплаты" если showSalary = false
{showSalary && (
  <Card>
    <CardTitle>Расчёт зарплаты</CardTitle>
    ...
  </Card>
)}
```

---

## SQL Миграция

```sql
-- Migration: Add show_salary column to kpi_settings

ALTER TABLE public.kpi_settings
ADD COLUMN IF NOT EXISTS show_salary BOOLEAN NOT NULL DEFAULT TRUE;

COMMENT ON COLUMN public.kpi_settings.show_salary IS 
  'When false, only hours are displayed in KPI, salary calculations are hidden';
```

---

## Сводка изменений

| Файл | Изменение |
|------|-----------|
| `backend/app/db/models/kpi_setting.py` | Добавить поле `show_salary` |
| `backend/app/schemas/kpi_settings.py` | Добавить `show_salary` в схемы |
| `backend/app/api/v1/routers/kpi_settings.py` | Обновить GET/POST для нового поля |
| `src/components/AdminKPIContent.tsx` | Селектор месяца + переключатель + условный рендеринг |
| `src/components/UserKPIContent.tsx` | Условный рендеринг зарплаты на основе настройки |
| SQL миграция | Добавить колонку `show_salary` |

---

## Результат

- Администратор может просматривать KPI за любой месяц
- Возможность скрыть денежные расчёты от всех пользователей
- Гибкость: можно показывать только часы для прозрачности работы без раскрытия зарплат
