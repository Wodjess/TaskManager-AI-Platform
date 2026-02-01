
# План: Переделать загрузку файлов по аналогии с рабочей реализацией

## Проблема

В `CreateTaskDialog` загрузка файлов реализована **синхронно** через endpoint `/tasks/create-with-attachments`, который пытается за один HTTP-запрос:
1. Создать задачу
2. Загрузить файлы в Git
3. Вернуть результат

Это приводит к таймаутам nginx (> 60 сек для больших файлов).

## Рабочее решение

В `TaskSubmissionWizard` → "Загрузить файлы напрямую" используется **асинхронный паттерн**:

```text
┌─────────────────┐      POST /edge/start-file-upload     ┌─────────────────┐
│    Клиент       │ ──────────────────────────────────────▶│    Backend      │
│                 │      (multipart/form-data)            │                 │
│                 │◀────────────────────────────────────── │  Создаёт job    │
│                 │      { jobId: "xxx" }                 │  Запускает BG   │
│                 │      HTTP 202 Accepted                │                 │
└────────┬────────┘                                       └────────┬────────┘
         │                                                         │
         │  ┌─────────────────────────────────────────────────────┐│
         │  │ Background Task:                                    ││
         │  │ 1. Сохраняет файлы                                  ││
         │  │ 2. Коммитит в Git                                   ││
         │  │ 3. Обновляет job.status = "completed"               ││
         └──┤                                                     ├┘
            └─────────────────────────────────────────────────────┘
         │
         │  POST /edge/check-file-upload { jobId }
         ├──────────────────────────────────────────────────────────▶
         │◀───────────────────────────────────────────────────────── { status: "processing" }
         │  ... poll every 1 sec ...
         ├──────────────────────────────────────────────────────────▶
         │◀───────────────────────────────────────────────────────── { status: "completed" }
```

## Решение

Использовать **тот же подход** для прикрепления файлов при создании задачи:

### Вариант A (Рекомендуемый): Создать отдельный endpoint для attachments

1. Создать задачу обычным POST `/tasks/create` (быстро)
2. Если есть файлы → вызвать новый endpoint `/tasks/upload-attachments` (асинхронный)
3. Поллить статус через `/tasks/check-attachment-upload`

### Вариант B: Переиспользовать существующую инфраструктуру

Использовать существующие endpoints:
- `/edge/start-file-upload` — уже умеет загружать файлы в Git
- Модифицировать, чтобы сохранял metadata в `task.attachments`

---

## Этап 1: Backend — Создать асинхронный endpoint для attachments

### Новые файлы/изменения

**Файл:** `backend/app/api/v1/routers/tasks.py`

Добавить endpoints:
- `POST /tasks/upload-attachments` — принимает файлы, создаёт job, возвращает jobId
- `POST /tasks/check-attachment-upload` — возвращает статус job

**Логика:**
1. Endpoint возвращает `HTTP 202 + jobId` за < 1 секунду
2. Background task:
   - Загружает файлы в Git (используя `GitProviderService`)
   - Обновляет `task.attachments` (JSONB)
   - Обновляет статус job

---

## Этап 2: Новая модель для job tracking

Можно использовать существующую таблицу `file_upload_jobs` или создать новую `attachment_upload_jobs`.

**Рекомендация:** Переиспользовать `FileUploadJob` с дополнительным полем или просто использовать тот же подход.

---

## Этап 3: Frontend — Изменить логику CreateTaskDialog

**Файл:** `src/components/CreateTaskDialog.tsx`

Изменить `handleCreate`:

```typescript
const handleCreate = async () => {
  // 1. Создать задачу (быстро, без файлов)
  const taskResponse = await api.post('/tasks/create', {
    workspace_uuid: workspace.id,
    title,
    description,
    priority: parseInt(priority),
    deadline: deadline ? new Date(deadline).toISOString() : null,
    assigned_to: assignedTo || null,
  });

  const taskId = taskResponse.id;

  // 2. Если есть файлы — загрузить асинхронно
  if (files.length > 0) {
    setStep(2); // Показать "Загрузка файлов..."
    
    const formData = new FormData();
    formData.append('task_id', taskId);
    files.forEach(f => formData.append('files', f));

    const uploadResponse = await fetch('/api/v1/tasks/upload-attachments', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` },
      body: formData,
    });
    
    const { jobId } = await uploadResponse.json();
    
    // 3. Поллить статус
    await pollAttachmentUpload(jobId);
  }
  
  // 4. Показать успех
  setStep(3);
};
```

---

## Этап 4: UI для отображения прогресса загрузки

Добавить промежуточный step с индикатором загрузки файлов (аналогично `file-upload-verification` в TaskSubmissionWizard).

---

## Итоговая архитектура

```text
CreateTaskDialog
    │
    ├── Шаг 1: Название + Описание
    │
    ├── Шаг 2: Параметры + Выбор файлов
    │
    ├── [Нажатие "Создать"]
    │       │
    │       ├── POST /tasks/create → создаёт задачу (< 1 сек)
    │       │
    │       └── POST /tasks/upload-attachments → возвращает jobId (< 1 сек)
    │               │
    │               └── Background: загрузка в Git + обновление task.attachments
    │
    ├── Шаг 3: Индикатор загрузки файлов (polling)
    │
    └── Шаг 4: Успех
```

---

## Преимущества

1. **Никаких таймаутов** — HTTP запросы < 1 сек
2. **Надёжность** — если загрузка файлов упадёт, задача уже создана
3. **Консистентность** — тот же паттерн, что в "Загрузить файлы напрямую"
4. **UX** — пользователь видит прогресс загрузки

---

## Файлы для изменения

| Файл | Изменения |
|------|-----------|
| `backend/app/api/v1/routers/tasks.py` | Добавить `upload-attachments`, `check-attachment-upload`, background task |
| `backend/app/schemas/task.py` | Добавить схемы для новых endpoints |
| `src/components/CreateTaskDialog.tsx` | Разделить создание и загрузку, добавить polling и step загрузки |

---

## Удаление старого кода

Удалить endpoint `/tasks/create-with-attachments` — он больше не нужен (или оставить как fallback для маленьких файлов).
