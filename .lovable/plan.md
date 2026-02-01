
# План: Исправление багов перед деплоем на прод

## Обзор проблем

| # | Проблема | Критичность | Файл |
|---|----------|-------------|------|
| 1 | `session_id` не передаётся в `_stream_responses_api` | **Критическая** | `edge_creation_space.py` |
| 2 | `session_id` не передаётся в `_execute_tool` внутри Responses API | **Критическая** | `edge_creation_space.py` |
| 3 | Отсутствует workspace_id валидация в upload endpoint | Средняя | `edge_creation_space.py` |

---

## Проблема 1: Отсутствует session_id в _stream_responses_api

### Текущий код (строки 1516-1525):
```python
async def _stream_responses_api(
    db: AsyncSession,
    workspace_id: str,
    client: AIClient,
    endpoint: str,
    headers: dict,
    payload: dict,
    messages: list[dict],
    iteration: int,
) -> AsyncGenerator[str, None]:
```

### Проблема:
Функция `_stream_responses_api` не принимает параметр `session_id`, но он нужен для доступа к загруженным файлам.

### Решение:
Добавить `session_id: str | None = None` в сигнатуру функции.

---

## Проблема 2: session_id не передаётся в _execute_tool

### Текущий код (строки 1624-1626):
```python
result, event = await _execute_tool(
    db, workspace_id, client, fc["name"], tool_args
)
```

### Проблема:
При вызове `_execute_tool` внутри `_stream_responses_api` параметр `session_id` не передаётся. Это означает, что когда AI использует модель с Responses API (например, `gpt-5.1-codex-max`) и вызывает `view_user_files`, инструмент вернёт "Пользователь не загружал файлы", хотя файлы есть.

### Решение:
Передать `session_id` в вызов `_execute_tool`.

---

## Проблема 3: session_id не передаётся в вызов _stream_responses_api

### Текущий код (строки 1353-1355):
```python
async for event_str in _stream_responses_api(
    db, workspace_id, client, endpoint, headers, payload, messages, iteration
):
```

### Проблема:
Вызов `_stream_responses_api` из `_stream_with_tools` не передаёт `session_id`.

### Решение:
Добавить `session_id` в вызов.

---

## Конкретные изменения

### Файл: `backend/app/api/v1/routers/edge_creation_space.py`

#### Изменение 1: Добавить session_id в сигнатуру _stream_responses_api

**Строка 1516-1525** — добавить параметр:

```python
async def _stream_responses_api(
    db: AsyncSession,
    workspace_id: str,
    client: AIClient,
    endpoint: str,
    headers: dict,
    payload: dict,
    messages: list[dict],
    iteration: int,
    session_id: str | None = None,  # <-- ДОБАВИТЬ
) -> AsyncGenerator[str, None]:
```

#### Изменение 2: Передать session_id в _execute_tool

**Строка 1624-1626** — добавить session_id:

```python
result, event = await _execute_tool(
    db, workspace_id, client, fc["name"], tool_args, session_id  # <-- ДОБАВИТЬ
)
```

#### Изменение 3: Передать session_id при вызове _stream_responses_api

**Строка 1353-1355** — добавить session_id:

```python
async for event_str in _stream_responses_api(
    db, workspace_id, client, endpoint, headers, payload, messages, iteration, session_id  # <-- ДОБАВИТЬ
):
```

---

## Схема исправления

```text
_stream_with_tools(db, workspace_uuid, client, messages, memory, session_id)
        │
        ├─── Chat Completions API (OpenAI/DeepSeek)
        │           │
        │           └─── _execute_tool(..., session_id) ✓ Уже работает
        │
        ├─── Google API
        │           │
        │           └─── _execute_tool(..., session_id) ✓ Уже работает (строка 1331)
        │
        └─── Responses API (gpt-5.1-codex-max)
                    │
                    └─── _stream_responses_api(..., session_id) ✗ НЕ ПЕРЕДАЁТСЯ
                                │
                                └─── _execute_tool(...) ✗ session_id ОТСУТСТВУЕТ
```

**После исправления:**
```text
_stream_with_tools(db, workspace_uuid, client, messages, memory, session_id)
        │
        └─── Responses API
                    │
                    └─── _stream_responses_api(..., session_id) ✓ ПЕРЕДАЁТСЯ
                                │
                                └─── _execute_tool(..., session_id) ✓ ПЕРЕДАЁТСЯ
```

---

## Сводка изменений

| Строки | Изменение |
|--------|-----------|
| 1516-1525 | Добавить `session_id: str \| None = None` в сигнатуру `_stream_responses_api` |
| 1353-1355 | Передать `session_id` в вызов `_stream_responses_api` |
| 1624-1626 | Передать `session_id` в вызов `_execute_tool` внутри `_stream_responses_api` |

---

## После исправления

Функциональность загрузки файлов будет работать для всех моделей:
- Chat Completions API (OpenAI, DeepSeek, Anthropic)
- Google Gemini API
- OpenAI Responses API (gpt-5.1-codex-max и подобные)

---

## Проверка перед деплоем

После внесения изменений рекомендуется:
1. Перезапустить Docker-контейнер: `docker compose up --build -d`
2. Загрузить тестовый файл в Creation Space
3. Попросить AI: "Опиши содержимое загруженного файла"
4. Проверить что AI использует инструмент `view_user_files` и возвращает содержимое
