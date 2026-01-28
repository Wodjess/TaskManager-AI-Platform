
# План исправления: AttributeError в edge_file_upload.py

## Диагностика ошибки

Ошибка происходит в строке 252:
```python
provider, model = await client.get_model_for_action(ACTION_KEY, workspace_id)
```

**Причина:** Метод `get_model_for_action()` **не существует** в классе `AIClient`. 

Класс `AIClient` имеет следующие публичные методы:
- `chat(action_key, workspace_id, messages, max_tokens) -> str`
- `chat_json(action_key, workspace_id, messages, max_tokens) -> tuple[dict, dict]`
- `chat_json_payload(action_key, workspace_id, messages, max_tokens) -> dict`
- `embed_text(action_key, workspace_id, input_text, model, dimensions) -> list[float]`

Все эти методы **внутри себя** вызывают `_get_model_settings()` для получения настроек модели — не нужно получать их отдельно.

## Правильный паттерн (из TaskService)

В файле `backend/app/services/tasks.py` (строки 450-459) код использует:
```python
client = AIClient(db)
parsed_response, raw_response = await client.chat_json(
    action_key="code_verification",
    workspace_id=uuid.UUID(workspace_id),
    messages=[
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": prompt},
    ],
    max_tokens=settings.task_verification_max_tokens,
)
```

## Исправление

**Файл:** `backend/app/api/v1/routers/edge_file_upload.py`

**Строки 248-267 — заменить на:**

```python
# Build prompt and call AI
prompt = _build_verification_prompt(task_description, files_info)

system_prompt = (
    "You are a file verification AI. Analyze uploaded files against task requirements. "
    "Always respond with valid JSON."
)

client = AIClient(db)
parsed_response, raw_response = await client.chat_json(
    action_key=ACTION_KEY,
    workspace_id=workspace_id,
    messages=[
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": prompt},
    ],
    max_tokens=2000,
)

# Parse AI response - already parsed by chat_json
passed = parsed_response.get("passed", False)
confidence = parsed_response.get("confidence", 0)
feedback = parsed_response.get("feedback", "")
```

## Также удалить ненужный код

Строки 266-286 (ручной парсинг JSON) можно удалить, так как `chat_json` уже возвращает распарсенный словарь.

## Дополнительно

После исправления нужно убедиться, что в `ai_model_settings` есть запись с `action_key = 'file_upload_verification'`. Если её нет, функция синхронизации в ModelsTab должна её добавить, либо нужно добавить вручную.

## Файлы для изменения

| Файл | Изменение |
|------|-----------|
| `backend/app/api/v1/routers/edge_file_upload.py` | Заменить вызов AI на `chat_json()` с правильной сигнатурой |
