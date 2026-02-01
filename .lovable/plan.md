
# План: Исправление ошибки "Invalid passed field" при оценке задачи

## Диагностика

Ошибка происходит в функции `_estimate_file_upload_task`:

```
Failed to estimate task hours for task 223c7cc8-...: 502: Invalid "passed" field
```

**Причина**: Метод `client.chat_json()` используется для AI-запроса, который возвращает `{hours, reasoning}`. Но `chat_json` вызывает парсер `_parse_json_content`, который проверяет наличие полей `passed`, `confidence`, `feedback` — это структура для верификации кода, а не для оценки часов.

## Решение

Заменить `chat_json` на `chat_json_payload` — этот метод использует `_parse_json_any_content`, который просто парсит любой JSON без валидации структуры.

---

## Изменения

### Файл: `backend/app/api/v1/routers/edge_file_upload.py`

**Строки 266-275** — заменить вызов метода:

```python
# Было:
client = AIClient(db)
payload, _ = await client.chat_json(
    action_key="file_upload_estimation",
    workspace_id=workspace_id,
    messages=[...],
    max_tokens=2000,
)

# Станет:
client = AIClient(db)
payload = await client.chat_json_payload(
    action_key="file_upload_estimation",
    workspace_id=workspace_id,
    messages=[...],
    max_tokens=2000,
)
```

---

## Сводка

| Файл | Строки | Изменение |
|------|--------|-----------|
| `backend/app/api/v1/routers/edge_file_upload.py` | 267-275 | Заменить `chat_json` на `chat_json_payload` |

---

## Результат

После исправления:
- AI-оценка часов будет работать корректно
- Ответ `{hours, reasoning}` будет парситься без валидации структуры верификации
- Задача будет успешно завершена с автоматической оценкой времени
