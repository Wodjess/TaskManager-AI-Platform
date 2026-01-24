

# План: Миграция File Finder на Server-Sent Events (SSE)

## Цель

Заменить механизм polling (300+ HTTP запросов) на SSE-стрим, обеспечивающий:
- Одно HTTP-соединение вместо 300+ запросов
- Мгновенные обновления статуса и tool_log
- Снижение нагрузки на сервер

## Архитектурный подход

Используем паттерн "Polling Inside SSE" - endpoint держит соединение открытым и периодически проверяет БД на изменения, отправляя события клиенту. Это проще, чем переделка фоновой задачи на прямую запись в стрим.

```text
┌─────────────┐    SSE Connection     ┌─────────────┐    DB Polling    ┌─────────────┐
│   Browser   │ ────────────────────> │   Backend   │ <───────────────>│  Database   │
│             │ <──── status events   │   SSE EP    │   read job       │  (job row)  │
│             │ <──── tool_log events │             │   every 1-2s     │             │
│             │ <──── done/error      │             │                  │             │
└─────────────┘                       └─────────────┘                  └─────────────┘
                                            ▲
                                            │ Writes status/tool_log
                                      ┌─────┴─────┐
                                      │ Background│
                                      │    Job    │
                                      └───────────┘
```

## Изменения

### 1. Backend: Новый SSE endpoint

**Файл:** `backend/app/api/v1/routers/edge_file_finder.py`

Добавить новый endpoint `/stream-file-finder-status` с async generator:

```python
from fastapi.responses import StreamingResponse

@router.post("/stream-file-finder-status")
async def stream_file_finder_status(
    payload: EdgeStreamFileFinderRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    # Валидация токена и job_id
    # Возврат StreamingResponse с генератором
    return StreamingResponse(
        _stream_job_status(job_id, db),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
```

Генератор будет:
1. Проверять статус job каждые 1-2 секунды
2. Отправлять SSE-события при изменениях в `tool_log` или `status`
3. Завершать стрим при `status == "completed"` или `status == "failed"`

### 2. Backend: Schema для нового endpoint

**Файл:** `backend/app/schemas/edge_file_finder.py`

```python
class EdgeStreamFileFinderRequest(BaseModel):
    job_id: str = Field(..., alias="jobId")

    class Config:
        populate_by_name = True
```

### 3. Backend: Async Generator для SSE

**Файл:** `backend/app/api/v1/routers/edge_file_finder.py`

```python
async def _stream_job_status(
    job_id: uuid.UUID,
    initial_db: AsyncSession,
) -> AsyncGenerator[str, None]:
    """Stream job status updates via SSE."""
    last_tool_log_len = 0
    last_status = ""
    max_iterations = 1500  # 25 minutes with 1s interval
    iteration = 0
    
    while iteration < max_iterations:
        iteration += 1
        
        async with SessionLocal() as db:
            job = await db.get(FileFinderJob, job_id)
            
            if not job:
                yield f"data: {json.dumps({'type': 'error', 'message': 'Job not found'})}\n\n"
                return
            
            # Send status update if changed
            if job.status != last_status:
                last_status = job.status
                yield f"data: {json.dumps({'type': 'status', 'status': job.status})}\n\n"
            
            # Send new tool_log entries
            if job.tool_log and len(job.tool_log) > last_tool_log_len:
                new_entries = job.tool_log[last_tool_log_len:]
                for entry in new_entries:
                    yield f"data: {json.dumps({'type': 'tool_log', 'entry': entry})}\n\n"
                last_tool_log_len = len(job.tool_log)
            
            # Check completion
            if job.status == "completed":
                yield f"data: {json.dumps({
                    'type': 'completed',
                    'result': {
                        'filesFound': job.result.get('files_found', []) if job.result else [],
                        'reasoning': job.result.get('reasoning', '') if job.result else '',
                        'confidence': job.result.get('confidence', 0) if job.result else 0,
                    }
                })}\n\n"
                yield "data: [DONE]\n\n"
                return
            
            if job.status == "failed":
                yield f"data: {json.dumps({
                    'type': 'failed',
                    'errorMessage': job.error_message or 'Unknown error'
                })}\n\n"
                yield "data: [DONE]\n\n"
                return
        
        # Wait before next check
        await asyncio.sleep(1)
    
    # Timeout
    yield f"data: {json.dumps({'type': 'timeout', 'message': 'Job monitoring timed out'})}\n\n"
    yield "data: [DONE]\n\n"
```

### 4. Frontend: Переключение на SSE

**Файл:** `src/components/TaskSubmissionWizard.tsx`

Заменить функцию `pollFileFinderStatus` на SSE-подключение:

```typescript
const streamFileFinderStatus = async (jobId: string) => {
  const token = localStorage.getItem('access_token');
  const baseUrl = import.meta.env.VITE_API_URL || '';
  
  try {
    const response = await fetch(`${baseUrl}/edge/stream-file-finder-status`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify({ jobId }),
    });
    
    if (!response.ok) throw new Error('Failed to connect to stream');
    
    const reader = response.body?.getReader();
    if (!reader) throw new Error('No response body');
    
    await readSSEStream(reader, {
      onEvent: (event) => {
        if (event.type === 'tool_log') {
          // Append new tool log entry
          setToolLog(prev => [...prev, event.entry as ToolLogEntry]);
        } else if (event.type === 'status') {
          // Status changed (e.g., pending -> processing)
          console.log('[SSE] Status:', event.status);
        } else if (event.type === 'completed') {
          const result = event.result as any;
          const passed = result.confidence >= 75 && result.filesFound?.length > 0;
          setIsFindingFiles(false);
          setResultPassed(passed);
          setResultData({
            confidence: result.confidence || 0,
            reasoning: result.reasoning || '',
            filesFound: result.filesFound || [],
            type: 'file-finder',
          });
          setStep('result');
          if (passed) onSuccess();
        } else if (event.type === 'failed') {
          setIsFindingFiles(false);
          setResultPassed(false);
          setResultData({
            confidence: 0,
            reasoning: event.errorMessage || 'Не удалось выполнить поиск',
            filesFound: [],
            type: 'file-finder',
          });
          setStep('result');
        } else if (event.type === 'timeout') {
          setIsFindingFiles(false);
          setResultPassed(false);
          setResultData({
            confidence: 0,
            reasoning: 'Поиск занял слишком много времени',
            filesFound: [],
            type: 'file-finder',
          });
          setStep('result');
        }
      },
      onError: (error) => {
        console.error('[SSE] Error:', error);
      },
      onDone: () => {
        console.log('[SSE] Stream completed');
      },
    });
  } catch (error) {
    console.error('SSE connection error:', error);
    setIsFindingFiles(false);
    setResultPassed(false);
    setResultData({
      confidence: 0,
      reasoning: error instanceof Error ? error.message : 'Ошибка подключения',
      filesFound: [],
      type: 'file-finder',
    });
    setStep('result');
  }
};
```

### 5. Frontend: Обновить startFileFinder

**Файл:** `src/components/TaskSubmissionWizard.tsx`

Изменить вызов в `startFileFinder`:

```typescript
// Было:
pollFileFinderStatus(data.jobId);

// Станет:
streamFileFinderStatus(data.jobId);
```

### 6. Frontend: Добавить import

**Файл:** `src/components/TaskSubmissionWizard.tsx`

```typescript
import { readSSEStream, SSEEvent } from '@/utils/sse';
```

## Сохранение обратной совместимости

Endpoint `/check-file-finder` остается для:
- Возможного fallback при проблемах с SSE
- Других клиентов, использующих polling

## Типы SSE-событий

| Тип события | Описание | Payload |
|-------------|----------|---------|
| `status` | Изменение статуса job | `{ status: "pending" \| "processing" }` |
| `tool_log` | Новая запись в лог инструментов | `{ entry: ToolLogEntry }` |
| `completed` | Job успешно завершен | `{ result: { filesFound, reasoning, confidence } }` |
| `failed` | Job завершен с ошибкой | `{ errorMessage: string }` |
| `timeout` | Таймаут мониторинга | `{ message: string }` |
| `error` | Ошибка стрима | `{ message: string }` |

## Затронутые файлы

| Файл | Изменение |
|------|-----------|
| `backend/app/schemas/edge_file_finder.py` | Добавить `EdgeStreamFileFinderRequest` |
| `backend/app/api/v1/routers/edge_file_finder.py` | Добавить `/stream-file-finder-status` endpoint и `_stream_job_status` generator |
| `src/components/TaskSubmissionWizard.tsx` | Заменить `pollFileFinderStatus` на `streamFileFinderStatus`, добавить SSE import |

## Ожидаемый результат

- Снижение HTTP-запросов с 300+ до 1 на сессию File Finder
- Мгновенные обновления tool_log в UI (без задержки в 1 секунду между запросами)
- Снижение нагрузки на сервер и сеть

