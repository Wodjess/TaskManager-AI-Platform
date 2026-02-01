

# План: Прикрепление файлов при создании задачи

## Обзор

Добавление возможности админам прикреплять файлы к задачам при создании. Файлы будут загружаться в репозиторий "Uploaded Files" (аналогично существующей системе загрузки при сдаче задач), а исполнители смогут скачивать их из карточки задачи.

## Архитектурное решение

```text
┌─────────────────────────────────────────────────────────────────┐
│                    CreateTaskDialog                             │
│  ┌──────────────────┐    ┌──────────────────────────────────┐   │
│  │ Шаг 1: Название  │───▶│ Шаг 2: Параметры + Файлы         │   │
│  │ + Описание       │    │  - Приоритет                     │   │
│  └──────────────────┘    │  - Дедлайн                       │   │
│                          │  - Исполнитель                   │   │
│                          │  - 📎 Прикрепить файлы (drag&drop)│   │
│                          └──────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────┐
│              Backend: /tasks/create-with-attachments            │
│  1. Создать задачу в БД                                         │
│  2. Загрузить файлы в Git репозиторий (Uploaded Files)          │
│  3. Сохранить metadata файлов в task.attachments (JSONB)        │
└─────────────────────────────────────────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────────────┐
│                TaskCard: Отображение вложений                   │
│  📎 Прикрепленные файлы:                                        │
│  ├── 📄 document.pdf       [⬇ Скачать]                          │
│  ├── 📊 data.xlsx          [⬇ Скачать]                          │
│  └── 📝 notes.docx         [⬇ Скачать]                          │
└─────────────────────────────────────────────────────────────────┘
```

## Этапы реализации

### Этап 1: База данных — новое поле attachments

Добавить JSONB поле `attachments` в таблицу `tasks` для хранения метаданных прикрепленных файлов.

**Структура данных:**
```json
[
  {
    "filename": "document.pdf",
    "path": "task-attachments/{task_id}/{filename}",
    "size": 102400,
    "uploaded_at": "2026-02-01T10:00:00Z",
    "commit_sha": "abc123...",
    "repo": "owner/uploaded-files"
  }
]
```

**Файлы:**
- `backend/app/db/models/task.py` — добавить `attachments: Mapped[list | None]`

---

### Этап 2: Backend — новый endpoint для загрузки файлов

Создать endpoint для загрузки файлов при создании задачи.

**Новый endpoint:**
```
POST /tasks/create-with-attachments
Content-Type: multipart/form-data

Fields:
- workspace_uuid: string
- title: string
- description: string (optional)
- priority: int
- deadline: datetime (optional)
- assigned_to: string (optional)
- files: File[] (multiple files)
```

**Логика:**
1. Валидация файлов (max 10 файлов, max 50MB каждый)
2. Создание задачи в БД
3. Поиск/создание репозитория "Uploaded Files" (используем существующий `find_or_create_uploaded_files_repo`)
4. Коммит файлов в репозиторий (используем существующий `commit_files_to_repo`)
5. Сохранение metadata в `task.attachments`

**Файлы:**
- `backend/app/api/v1/routers/tasks.py` — новый endpoint `create_with_attachments`
- `backend/app/schemas/task.py` — обновить схемы

---

### Этап 3: Backend — endpoint для скачивания файлов

Создать endpoint для скачивания прикрепленных файлов.

**Новый endpoint:**
```
POST /tasks/download-attachment
{
  "workspace_uuid": string,
  "task_id": string,
  "filename": string
}
```

**Логика:**
1. Проверить доступ пользователя к задаче
2. Найти файл в `task.attachments`
3. Получить содержимое из Git репозитория (используем `get_file_content_raw`)
4. Вернуть файл как StreamingResponse

**Файлы:**
- `backend/app/api/v1/routers/tasks.py` — endpoint `download_attachment`

---

### Этап 4: Frontend — UI загрузки в CreateTaskDialog

Добавить drag-and-drop зону для загрузки файлов на втором шаге диалога создания задачи.

**Компоненты:**
- Drag-and-drop зона (переиспользуем стиль из TaskSubmissionWizard)
- Список выбранных файлов с возможностью удаления
- Индикатор загрузки

**Файлы:**
- `src/components/CreateTaskDialog.tsx` — добавить UI загрузки файлов

---

### Этап 5: Frontend — отображение вложений в TaskCard

Добавить секцию "Прикрепленные файлы" в карточку задачи.

**UI:**
- Иконка 📎 с названием файла
- Кнопка скачивания для каждого файла
- Показывать размер файла

**Файлы:**
- `src/components/TaskCard.tsx` — добавить секцию вложений
- Добавить функцию скачивания файла через API

---

### Этап 6: Обновление схем и API клиента

Обновить типы и схемы для поддержки attachments.

**Файлы:**
- `backend/app/schemas/task.py` — добавить `attachments` в `TaskResponse`, `TaskUpdatePatch`
- `src/integrations/api/client.ts` — добавить методы для работы с вложениями

---

## Технические детали

### Безопасность
- Проверка workspace membership для всех операций
- Валидация размера файлов (max 50MB)
- Валидация количества файлов (max 10)

### Ограничения
- Максимум 10 файлов на задачу
- Максимум 50MB на файл
- Поддерживаемые форматы: любые (PDF, DOCX, XLSX, изображения, архивы и т.д.)

### Переиспользуемый код
- `GitProviderService.find_or_create_uploaded_files_repo()` — поиск/создание репозитория
- `GitProviderService.commit_files_to_repo()` — коммит файлов
- `GitProviderService.get_file_content_raw()` — получение содержимого файла
- UI drag-and-drop из `TaskSubmissionWizard.tsx`

### Путь хранения файлов в репозитории
```
uploaded-files/
└── task-attachments/
    └── {task_id}/
        ├── document.pdf
        ├── data.xlsx
        └── notes.docx
```

