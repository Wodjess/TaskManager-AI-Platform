
# План: Добавление загрузки файлов в Creation Space

## Обзор

Добавим возможность прикреплять файлы (PDF, Word, Excel) к чату Creation Space, чтобы AI мог использовать их содержимое при создании задач.

## Архитектура

```text
┌─────────────────────────────────────────────────────────────────┐
│                     Frontend (AdminCreationSpace)                │
│  ┌─────────────────────┐    ┌────────────────────────────────┐  │
│  │  📎 Кнопка загрузки  │    │  💬 Чат + отображение файлов  │  │
│  │  (drag & drop)       │────▶│  [📄 doc.pdf] [📊 data.xlsx] │  │
│  └─────────────────────┘    └────────────────────────────────┘  │
│                                      │                           │
│                   POST /edge/creation-space-upload-files         │
│                                      ▼                           │
├──────────────────────────────────────────────────────────────────┤
│                     Backend (edge_creation_space.py)             │
│  ┌────────────────────────────────────────────────────────────┐  │
│  │  1. Парсинг PDF/Word/Excel → текст                         │  │
│  │  2. Сохранение в session storage (in-memory или Redis)     │  │
│  │  3. Возврат file_ids                                       │  │
│  └────────────────────────────────────────────────────────────┘  │
│                                      │                           │
│                   POST /edge/creation-space-chat                 │
│                                      ▼                           │
│  ┌────────────────────────────────────────────────────────────┐  │
│  │  Новый инструмент: view_user_files                         │  │
│  │  - Показать список загруженных файлов                      │  │
│  │  - Прочитать содержимое конкретного файла                  │  │
│  └────────────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────┘
```

---

## Этап 1: Backend - Хранение загруженных файлов

### 1.1 Схема запроса/ответа

Файл: `backend/app/schemas/edge_creation_space.py`

Добавим:

```python
class UploadedFileInfo(BaseModel):
    file_id: str
    filename: str
    size: int
    content_preview: str  # Первые 500 символов

class UploadFilesResponse(BaseModel):
    files: list[UploadedFileInfo]
    session_id: str  # Идентификатор сессии для связи с чатом
```

### 1.2 Хранилище файлов в памяти

Файл: `backend/app/api/v1/routers/edge_creation_space.py`

```python
# In-memory storage for uploaded files per session
# In production, consider Redis or database storage
_uploaded_files: dict[str, dict[str, dict]] = {}
# Structure: {session_id: {file_id: {filename, content, size, uploaded_at}}}

# Cleanup old sessions after 2 hours
SESSION_TTL = 7200
```

### 1.3 Endpoint для загрузки файлов

Добавим новый endpoint:

```python
@router.post("/creation-space-upload-files")
async def upload_files_for_chat(
    request: Request,
    files: list[UploadFile] = File(...),
    session_id: str = Form(None),  # Опционально, если уже есть сессия
    db: AsyncSession = Depends(get_db),
) -> UploadFilesResponse:
    """Upload files for Creation Space chat context."""
```

Логика:
1. Проверить авторизацию и workspace
2. Создать/получить session_id
3. Для каждого файла:
   - Проверить размер (≤50MB)
   - Определить тип (PDF/DOCX/XLSX/TXT)
   - Извлечь текст с помощью `_parse_pdf`, `_parse_docx`, `_parse_xlsx`
   - Сохранить в `_uploaded_files[session_id][file_id]`
4. Вернуть список файлов с preview

---

## Этап 2: Backend - Инструмент view_user_files

### 2.1 Определение инструмента

```python
VIEW_USER_FILES_TOOL = {
    "type": "function",
    "function": {
        "name": "view_user_files",
        "description": "Просмотреть файлы, которые пользователь загрузил в чат. Можно получить список файлов или содержимое конкретного файла.",
        "parameters": {
            "type": "object",
            "properties": {
                "file_id": {
                    "type": "string",
                    "description": "ID файла для просмотра содержимого. Если не указан, вернёт список всех загруженных файлов.",
                },
            },
            "required": [],
        },
    },
}
```

### 2.2 Реализация

```python
async def _execute_view_user_files(
    session_id: str,
    file_id: str | None = None,
) -> str:
    """View uploaded files or get specific file content."""
    session_files = _uploaded_files.get(session_id, {})
    
    if not session_files:
        return "Пользователь не загружал файлы в этот чат."
    
    if file_id:
        file_info = session_files.get(file_id)
        if not file_info:
            return f"Файл с ID {file_id} не найден."
        
        content = file_info["content"]
        # Ограничить до 8000 символов
        if len(content) > 8000:
            content = content[:8000] + "\n... [содержимое обрезано]"
        
        return f"""📄 Файл: {file_info['filename']}
Размер: {file_info['size'] // 1024}KB

Содержимое:
{content}"""
    
    # Return list of all files
    result = "📎 Загруженные пользователем файлы:\n\n"
    for fid, info in session_files.items():
        preview = info["content"][:200] + "..." if len(info["content"]) > 200 else info["content"]
        result += f"• [{fid}] {info['filename']} ({info['size'] // 1024}KB)\n"
        result += f"  Превью: {preview}\n\n"
    
    return result
```

### 2.3 Добавить в ALL_TOOLS

```python
ALL_TOOLS = [
    # ... существующие инструменты ...
    VIEW_USER_FILES_TOOL,
]
```

### 2.4 Добавить в _execute_tool

```python
if tool_name == "view_user_files":
    result = await _execute_view_user_files(
        session_id,  # Нужно передать session_id в функцию
        tool_args.get("file_id"),
    )
    return result, None
```

---

## Этап 3: Backend - Модификация chat endpoint

### 3.1 Добавить session_id в запрос

Файл: `backend/app/schemas/edge_creation_space.py`

```python
class CreationSpaceChatRequest(BaseModel):
    question: str
    chat_history: list[ChatHistoryItem] | None = None
    workspace_id: str | None = None
    memory: list[MemoryItem] | None = None
    session_id: str | None = None  # NEW: для связи с загруженными файлами
```

### 3.2 Передать session_id в _stream_with_tools

```python
return StreamingResponse(
    _stream_with_tools(
        db, workspace_uuid, client, messages, 
        payload.memory, 
        payload.session_id  # NEW
    ),
    ...
)
```

### 3.3 Обновить system prompt

Если есть загруженные файлы, добавить в prompt:

```python
def _build_system_prompt(memory, session_id) -> str:
    # ... существующий код ...
    
    files_section = ""
    if session_id and session_id in _uploaded_files:
        files = _uploaded_files[session_id]
        if files:
            files_section = "\n\n=== ЗАГРУЖЕННЫЕ ПОЛЬЗОВАТЕЛЕМ ФАЙЛЫ ===\n"
            files_section += "Пользователь прикрепил файлы к чату. Используй view_user_files чтобы просмотреть их содержимое.\n"
            for fid, info in files.items():
                files_section += f"• [{fid}] {info['filename']}\n"
```

---

## Этап 4: Frontend - UI для загрузки файлов

### 4.1 Добавить состояние

Файл: `src/components/AdminCreationSpace.tsx`

```typescript
interface UploadedFile {
  file_id: string;
  filename: string;
  size: number;
  content_preview: string;
}

const [uploadedFiles, setUploadedFiles] = useState<UploadedFile[]>([]);
const [sessionId, setSessionId] = useState<string | null>(null);
const [uploading, setUploading] = useState(false);
const fileInputRef = useRef<HTMLInputElement>(null);
```

### 4.2 Кнопка загрузки файлов

Рядом с input для сообщения добавить кнопку "📎":

```tsx
<div className="flex gap-2">
  <input
    ref={fileInputRef}
    type="file"
    multiple
    accept=".pdf,.docx,.xlsx,.xls,.txt"
    className="hidden"
    onChange={handleFileSelect}
  />
  <Button
    variant="outline"
    size="icon"
    onClick={() => fileInputRef.current?.click()}
    disabled={uploading || chatLoading}
  >
    {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Paperclip className="h-4 w-4" />}
  </Button>
  <Input ... />
  <Button onClick={handleChatSend} ... />
</div>
```

### 4.3 Отображение загруженных файлов

Над input показывать чипы с файлами:

```tsx
{uploadedFiles.length > 0 && (
  <div className="flex flex-wrap gap-2 mb-2">
    {uploadedFiles.map(file => (
      <Badge key={file.file_id} variant="secondary" className="flex items-center gap-1">
        <FileText className="h-3 w-3" />
        {file.filename}
        <button onClick={() => removeFile(file.file_id)}>
          <X className="h-3 w-3" />
        </button>
      </Badge>
    ))}
  </div>
)}
```

### 4.4 Функция загрузки файлов

```typescript
const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
  const files = e.target.files;
  if (!files || files.length === 0) return;
  
  setUploading(true);
  try {
    const formData = new FormData();
    Array.from(files).forEach(f => formData.append('files', f));
    if (sessionId) formData.append('session_id', sessionId);
    
    const response = await api.post('/edge/creation-space-upload-files', formData, {
      headers: { 'Content-Type': 'multipart/form-data' }
    });
    
    setUploadedFiles(prev => [...prev, ...response.data.files]);
    if (!sessionId) setSessionId(response.data.session_id);
    
    toast({ title: 'Файлы загружены', description: `${files.length} файл(ов) добавлено` });
  } catch (error) {
    toast({ variant: 'destructive', title: 'Ошибка загрузки' });
  } finally {
    setUploading(false);
    e.target.value = '';
  }
};
```

### 4.5 Передать session_id при отправке сообщения

```typescript
const response = await fetch(`${baseUrl}/edge/creation-space-chat`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
  body: JSON.stringify({
    question: chatInput,
    chat_history: chatMessages.map(m => ({ role: m.role, content: m.content })),
    workspace_id: currentWorkspaceId,
    memory: memory,
    session_id: sessionId,  // NEW
  }),
});
```

---

## Этап 5: Обновить ToolCallIndicator

Добавить лейбл для нового инструмента:

```typescript
const labels: Record<string, string> = {
  // ... существующие ...
  view_user_files: 'Просмотр загруженных файлов',
};
```

---

## Сводка изменений

| Файл | Изменения |
|------|-----------|
| `backend/app/schemas/edge_creation_space.py` | Добавить `UploadedFileInfo`, `UploadFilesResponse`, `session_id` в `CreationSpaceChatRequest` |
| `backend/app/api/v1/routers/edge_creation_space.py` | Добавить хранилище `_uploaded_files`, endpoint `upload-files`, инструмент `VIEW_USER_FILES_TOOL`, функцию `_execute_view_user_files` |
| `src/components/AdminCreationSpace.tsx` | Добавить UI загрузки файлов, состояние `uploadedFiles`/`sessionId`, передачу `session_id` в chat |

---

## Поддерживаемые форматы файлов

| Формат | Расширение | Парсер |
|--------|------------|--------|
| PDF | `.pdf` | pypdf (первые 50 страниц) |
| Word | `.docx` | python-docx (все параграфы) |
| Excel | `.xlsx`, `.xls` | openpyxl (5 листов, 300 строк) |
| Текст | `.txt`, `.md`, `.csv` | UTF-8 декодирование |

---

## Ограничения

- Максимум 10 файлов за раз
- Максимум 50MB на файл
- Извлечённый текст ограничен 8000 символов на файл
- Сессия хранится 2 часа в памяти сервера
