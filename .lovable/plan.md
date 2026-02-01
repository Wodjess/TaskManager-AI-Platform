
# План: Прикрепление файлов к сообщению пользователя

## Проблема

Сейчас загруженные файлы отображаются в области ввода (над input) и **не связаны** с конкретным сообщением. После отправки сообщения файлы остаются в том же месте, хотя логически они должны быть привязаны к отправленному сообщению.

## Решение

Связать файлы с конкретным сообщением пользователя и отображать их под этим сообщением.

## Изменения

### Файл: `src/components/AdminCreationSpace.tsx`

#### 1. Обновить интерфейс ChatMessage

Добавить поле `attachedFiles` для хранения прикреплённых файлов:

```typescript
interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  toolCalls?: ToolCall[];
  taskConfirmations?: TaskConfirmation[];
  attachedFiles?: UploadedFile[];  // NEW: файлы, прикреплённые к сообщению
}
```

#### 2. Изменить логику отправки сообщения

В функции `handleChatSend`:
- Прикрепить текущие `uploadedFiles` к сообщению пользователя
- Очистить `uploadedFiles` после отправки (но оставить `sessionId` для backend)

```typescript
const handleChatSend = async () => {
  if (!chatInput.trim() || chatLoading) return;

  const userMessage: ChatMessage = { 
    role: 'user', 
    content: chatInput,
    attachedFiles: uploadedFiles.length > 0 ? [...uploadedFiles] : undefined,  // NEW
  };
  setChatMessages(prev => [...prev, userMessage]);
  setChatInput('');
  setUploadedFiles([]);  // NEW: очистить после прикрепления к сообщению
  // ... остальной код
};
```

#### 3. Отображать файлы под сообщением пользователя

Изменить рендеринг user-сообщения:

```tsx
{msg.role === 'user' && (
  <div className="ml-12">
    {/* Прикреплённые файлы */}
    {msg.attachedFiles && msg.attachedFiles.length > 0 && (
      <div className="flex flex-wrap gap-1.5 mb-2">
        {msg.attachedFiles.map(file => (
          <Badge key={file.file_id} variant="outline" className="text-xs py-0.5 px-2">
            <FileText className="h-3 w-3 mr-1" />
            {file.filename}
          </Badge>
        ))}
      </div>
    )}
    {/* Само сообщение */}
    <div className="p-4 rounded-lg bg-primary text-primary-foreground">
      <p className="text-sm whitespace-pre-wrap">{msg.content}</p>
    </div>
  </div>
)}
```

#### 4. Обновить область ввода

Показывать файлы в зоне ввода **только если есть незакреплённые файлы** (до отправки).

Код остаётся тот же, но теперь файлы автоматически очищаются при отправке.

## Визуальный результат

**До (текущее поведение):**
```
┌─────────────────────────────────────────┐
│ [Сообщение пользователя]                │
│ [Ответ AI]                              │
│                                         │
│ [📎 file.xlsx] ← файл болтается внизу   │
│ [_________________] [Отправить]         │
└─────────────────────────────────────────┘
```

**После (ожидаемое поведение):**
```
┌─────────────────────────────────────────┐
│ 📎 file.xlsx   ← прикреплено к сообщению│
│ [Сообщение пользователя]                │
│ [Ответ AI]                              │
│                                         │
│ [_________________] [Отправить]         │
└─────────────────────────────────────────┘
```

## Сводка изменений

| Строки | Изменение |
|--------|-----------|
| 72-77 | Добавить `attachedFiles?: UploadedFile[]` в интерфейс `ChatMessage` |
| 365-366 | Прикрепить `uploadedFiles` к `userMessage` при создании |
| 367 | Добавить `setUploadedFiles([])` после `setChatInput('')` |
| 581-585 | Обернуть user-сообщение в контейнер и добавить рендеринг прикреплённых файлов |
