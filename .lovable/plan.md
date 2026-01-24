
# План: Проверка активного File Finder при нажатии "Завершить"

## Цель

При нажатии на кнопку "Завершить" делать один запрос на проверку активного File Finder job. Если активный job найден - сразу открывать wizard на шаге `ai-search` с продолжением polling. Это позволит:
- Сократить количество лишних запросов
- Мгновенно восстанавливать сессию без дополнительных действий пользователя
- Убрать необходимость в вызове `start-file-finder` при восстановлении

## Архитектура решения

```text
+-------------------+    1. Click "Завершить"    +--------------------+
|    TaskCard       | -------------------------> | check-active-job   |
+-------------------+                            +--------------------+
                                                          |
                    +-------------------------------------+
                    |                                     |
           v-- No active job                   v-- Active job found
   +-------------------+                      +------------------------+
   | Open wizard at    |                      | Open wizard at         |
   | method-selection  |                      | ai-search + start poll |
   +-------------------+                      +------------------------+
```

## Изменения

### 1. Backend: Новый endpoint `check-active-file-finder`

**Файл:** `backend/app/api/v1/routers/edge_file_finder.py`

**Добавить новый endpoint после `check-file-finder` (~строка 971):**

```python
@router.post(
    "/check-active-file-finder",
    response_model=EdgeCheckActiveFileFinderResponse,
)
async def check_active_file_finder(
    payload: EdgeCheckActiveFileFinderRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeCheckActiveFileFinderResponse:
    """Check if there is an active file finder job for a task."""
    # Authentication
    auth_header = request.headers.get("Authorization") or ""
    if not auth_header.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Unauthorized")
    token = auth_header.removeprefix("Bearer ").strip()
    user, _ = await _get_user_and_payload(db, token)

    try:
        task_uuid = uuid.UUID(payload.task_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid task ID") from exc

    # Find active job
    active_job_result = await db.execute(
        select(FileFinderJob).where(
            FileFinderJob.task_id == task_uuid,
            or_(
                FileFinderJob.status == "pending",
                FileFinderJob.status == "processing"
            )
        )
    )
    active_job = active_job_result.scalars().first()

    if active_job:
        tool_log_entries = None
        if active_job.tool_log:
            tool_log_entries = [
                ToolLogEntry(
                    tool=entry.get("tool", ""),
                    args=entry.get("args"),
                    status=entry.get("status", ""),
                    timestamp=entry.get("timestamp", ""),
                )
                for entry in active_job.tool_log
            ]
        
        return EdgeCheckActiveFileFinderResponse(
            has_active_job=True,
            job_id=str(active_job.id),
            status=active_job.status,
            tool_log=tool_log_entries,
        )

    return EdgeCheckActiveFileFinderResponse(
        has_active_job=False,
        job_id=None,
        status=None,
        tool_log=None,
    )
```

### 2. Backend: Новые схемы для endpoint

**Файл:** `backend/app/schemas/edge_file_finder.py`

**Добавить новые Pydantic модели:**

```python
class EdgeCheckActiveFileFinderRequest(BaseModel):
    task_id: str = Field(..., alias="taskId")

    class Config:
        populate_by_name = True


class EdgeCheckActiveFileFinderResponse(BaseModel):
    has_active_job: bool = Field(..., alias="hasActiveJob")
    job_id: str | None = Field(None, alias="jobId")
    status: str | None = None
    tool_log: list[ToolLogEntry] | None = Field(None, alias="toolLog")

    class Config:
        populate_by_name = True
```

### 3. Frontend: TaskCard - проверка при нажатии "Завершить"

**Файл:** `src/components/TaskCard.tsx`

**Изменить `handleCompleteClick` (строка 119-121):**

```typescript
const [isCheckingActiveJob, setIsCheckingActiveJob] = useState(false);
const [activeJobData, setActiveJobData] = useState<{
  jobId: string;
  status: string;
  toolLog?: any[];
} | null>(null);

const handleCompleteClick = async () => {
  setIsCheckingActiveJob(true);
  try {
    const data = await api.post<{
      hasActiveJob: boolean;
      jobId?: string;
      status?: string;
      toolLog?: any[];
    }>('/edge/check-active-file-finder', { taskId: task.id });
    
    if (data.hasActiveJob && data.jobId) {
      setActiveJobData({
        jobId: data.jobId,
        status: data.status || 'processing',
        toolLog: data.toolLog,
      });
    } else {
      setActiveJobData(null);
    }
  } catch (error) {
    console.error('Error checking active job:', error);
    setActiveJobData(null);
  } finally {
    setIsCheckingActiveJob(false);
    setCommitSelectorOpen(true);
  }
};
```

**Передать данные в TaskSubmissionWizard (строки 179-190):**

```tsx
<TaskSubmissionWizard
  open={commitSelectorOpen}
  onOpenChange={(open) => {
    setCommitSelectorOpen(open);
    if (!open) setActiveJobData(null);
  }}
  taskId={task.id}
  taskTitle={task.title}
  taskDescription={task.description || ''}
  username={currentUsername}
  onSuccess={handleCommitVerificationSuccess}
  lastAiVerificationAt={task.last_ai_verification_at}
  lastAiVerificationBy={task.last_ai_verification_by}
  currentUserId={currentUserId}
  activeJobData={activeJobData}  // Новый prop
/>
```

### 4. Frontend: TaskSubmissionWizard - принять и использовать activeJobData

**Файл:** `src/components/TaskSubmissionWizard.tsx`

**Расширить props интерфейс (строки 37-48):**

```typescript
interface TaskSubmissionWizardProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  taskId: string;
  taskTitle: string;
  taskDescription: string;
  username: string;
  onSuccess: () => void;
  lastAiVerificationAt?: string | null;
  lastAiVerificationBy?: string | null;
  currentUserId: string;
  activeJobData?: {  // Новый prop
    jobId: string;
    status: string;
    toolLog?: any[];
  } | null;
}
```

**Добавить useEffect для восстановления сессии:**

```typescript
// Restore active session when dialog opens with activeJobData
useEffect(() => {
  if (open && activeJobData?.jobId) {
    setMethod('ai');
    setStep('ai-search');
    setIsFindingFiles(true);
    if (activeJobData.toolLog) {
      setToolLog(activeJobData.toolLog);
    }
    toast({
      title: "Сессия восстановлена",
      description: "Продолжаем отслеживать прогресс поиска",
    });
    pollFileFinderStatus(activeJobData.jobId);
  }
}, [open, activeJobData]);
```

## Логика работы после изменений

```text
Сценарий A: Нет активного job
1. Пользователь нажимает "Завершить"
2. TaskCard запрашивает /edge/check-active-file-finder
3. Получает hasActiveJob: false
4. Открывает wizard на шаге method-selection
5. Пользователь выбирает способ сдачи

Сценарий B: Есть активный job
1. Пользователь нажимает "Завершить"
2. TaskCard запрашивает /edge/check-active-file-finder
3. Получает hasActiveJob: true, jobId: "xxx", toolLog: [...]
4. Передает activeJobData в TaskSubmissionWizard
5. Wizard открывается сразу на ai-search с toolLog
6. useEffect запускает pollFileFinderStatus с существующим jobId
7. Показывается toast "Сессия восстановлена"
```

## Затронутые файлы

| Файл | Изменение |
|------|-----------|
| `backend/app/schemas/edge_file_finder.py` | Добавить схемы EdgeCheckActiveFileFinderRequest/Response |
| `backend/app/api/v1/routers/edge_file_finder.py` | Добавить endpoint /check-active-file-finder |
| `src/components/TaskCard.tsx` | Добавить проверку активного job при клике на "Завершить" |
| `src/components/TaskSubmissionWizard.tsx` | Добавить prop activeJobData и useEffect для восстановления |

## Преимущества решения

1. **1 запрос вместо многих** - проверка при клике вместо повторного start-file-finder
2. **Мгновенное восстановление** - wizard сразу открывается на нужном шаге с логом инструментов
3. **Сохранение текущего функционала** - если нет активного job, всё работает как раньше
4. **Нет дублирования логики** - используем существующий pollFileFinderStatus
