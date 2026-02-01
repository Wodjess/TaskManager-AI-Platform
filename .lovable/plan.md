
# План: Исправление загрузки файлов при создании задачи

## Проблема

При создании задачи с прикреплёнными файлами через `/tasks/create-with-attachments` возникает ошибка "Failed to fetch". Сервер логирует успешный OPTIONS запрос, но POST запрос не появляется в логах.

## Анализ

После изучения кода установлено:

1. **Логика выбора Git провайдера корректна** - метод `_resolve_provider` первым проверяет GITLAB_TOKEN, затем GITHUB_TOKEN
2. **Странный лог `/auth/github/redirect`** - это НЕ из нашего кода (поиск по проекту не нашёл такого маршрута)
3. **Ошибка "Failed to fetch"** указывает на сетевую проблему или таймаут

## Вероятные причины

```text
┌─────────────────────────────────────────────────────────────┐
│         Клиент отправляет POST запрос                       │
└─────────────────────────────────────────────────────────────┘
                           │
                           ▼
┌─────────────────────────────────────────────────────────────┐
│  OPTIONS запрос проходит (200 OK) - логируется              │
└─────────────────────────────────────────────────────────────┘
                           │
                           ▼
┌─────────────────────────────────────────────────────────────┐
│  POST запрос... НЕ логируется - где-то обрывается          │
│                                                             │
│  Возможные причины:                                         │
│  1. Таймаут на стороне reverse proxy (nginx)               │
│  2. Большой размер файла превышает лимит                   │
│  3. Ошибка в middleware до FastAPI                         │
│  4. Ошибка при валидации multipart/form-data               │
└─────────────────────────────────────────────────────────────┘
```

## Этапы исправления

### Этап 1: Добавить логирование в endpoint

Добавить детальное логирование в начале endpoint для отслеживания входящих запросов.

**Файл:** `backend/app/api/v1/routers/tasks.py`

**Изменения:**
- Добавить логирование сразу после входа в функцию
- Логировать информацию о файлах (количество, размеры, имена)
- Логировать workspace_uuid для отладки

---

### Этап 2: Улучшить обработку ошибок Git провайдера

Добавить явную проверку и информативные сообщения об ошибках при отсутствии Git провайдера.

**Файл:** `backend/app/api/v1/routers/tasks.py`

**Изменения:**
- Проверять наличие Git провайдера ДО попытки загрузки файлов
- Возвращать понятное сообщение об ошибке, если провайдер не настроен
- Не глотать HTTPException при загрузке файлов

---

### Этап 3: Добавить таймаут и retry на фронтенде

Добавить обработку таймаутов и более информативные сообщения об ошибках.

**Файл:** `src/components/CreateTaskDialog.tsx`

**Изменения:**
- Использовать AbortController для управления таймаутом (60 секунд)
- Показывать более детальные сообщения об ошибках
- Добавить информацию о прогрессе загрузки

---

### Этап 4: Проверка конфигурации сервера

Проверить и при необходимости увеличить лимиты на сервере.

**Файлы:**
- nginx.conf или docker-compose.yml (если есть)
- uvicorn параметры запуска

**Проверить:**
- `client_max_body_size` в nginx (должен быть минимум 100MB)
- Таймауты proxy_read_timeout, proxy_send_timeout

---

## Техническое решение

### Backend: Улучшенная обработка ошибок

```python
@router.post("/create-with-attachments", response_model=TaskResponse)
async def create_task_with_attachments(
    # ... параметры ...
) -> TaskResponse:
    import logging
    logger = logging.getLogger(__name__)
    
    # Логируем входящий запрос
    logger.info(f"create-with-attachments: workspace={workspace_uuid}, title={title}, files_count={len(files)}")
    
    # ... проверка membership ...
    
    # Проверяем наличие Git провайдера ДО создания задачи
    if files and len(files) > 0 and files[0].filename:
        git_service = GitProviderService(db)
        try:
            provider = await git_service.get_provider_config(workspace_uuid)
            logger.info(f"Using git provider: {provider.provider}")
        except HTTPException as e:
            logger.error(f"Git provider not configured: {e.detail}")
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Для загрузки файлов необходимо настроить Git провайдер (GitLab или GitHub) в настройках workspace"
            )
    
    # ... остальная логика ...
```

### Frontend: Добавление таймаута

```typescript
const handleCreate = async () => {
  // ... валидация ...
  
  if (files.length > 0) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 60000); // 60 сек
    
    try {
      const response = await fetch(`${API_URL}/tasks/create-with-attachments`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${getAccessToken()}` },
        body: formData,
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      
      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.detail || 'Ошибка сервера');
      }
    } catch (error) {
      if (error.name === 'AbortError') {
        throw new Error('Превышено время ожидания. Попробуйте загрузить меньше файлов.');
      }
      throw error;
    }
  }
};
```

---

## Результат

После внедрения:
- Ошибки Git провайдера будут явно сообщаться пользователю
- Логи сервера покажут точное место ошибки
- Пользователь увидит понятное сообщение вместо "Failed to fetch"
- Таймауты будут корректно обрабатываться
