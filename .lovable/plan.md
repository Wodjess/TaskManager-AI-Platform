
# План: Исправление ошибки "Missing reasoning_content" в Creation Space

## Диагностика

Ошибка происходит когда DeepSeek Reasoner вызывает **несколько инструментов** в одном ответе:

```
[CREATION-SPACE] Messages count: 6
[CREATION-SPACE] Iteration 4/50
[CREATION-SPACE] Messages count: 10  ← Увеличилось на 4 вместо 2
[CREATION-SPACE] API error 400: Missing `reasoning_content` field in the assistant message at message index 8
```

### Корневая причина

Текущая логика в Creation Space (строки 1428-1455):

```python
for idx, tc in tool_calls_in_progress.items():  # Несколько tool calls
    ...
    tool_result_messages = client.build_tool_result_messages(
        provider, tc["id"], tc["name"], tool_args, result,
        reasoning_content=reasoning_content if provider == "deepseek" else None,
    )
    messages.extend(tool_result_messages)
    reasoning_content = ""  # Сбрасывается после первого!
```

Каждый `build_tool_result_messages()` создаёт отдельную пару:
```
[assistant message с tool_calls[0]] + [tool message]
[assistant message с tool_calls[1]] + [tool message]  ← Без reasoning_content!
```

DeepSeek API требует `reasoning_content` в КАЖДОМ assistant message.

### Правильная структура

Один ответ LLM с несколькими tool calls должен стать:

```
[assistant message с tool_calls[0, 1, 2], reasoning_content="..."]
[tool message для tool_calls[0]]
[tool message для tool_calls[1]]
[tool message для tool_calls[2]]
```

---

## Решение

### Шаг 1: Добавить метод для batch tool results

**Файл:** `backend/app/services/ai_client.py`

Добавить новый метод `build_batch_tool_result_messages`:

```python
@staticmethod
def build_batch_tool_result_messages(
    provider: str,
    tool_calls: list[dict],  # [{"id", "name", "args", "result"}]
    reasoning_content: str | None = None,
) -> list[dict]:
    """Build messages for multiple tool calls from a single LLM response.
    
    For DeepSeek Reasoner, all tool_calls must be in ONE assistant message
    with the shared reasoning_content.
    """
    if provider == "google":
        # Google: model message + user message for each call
        result = []
        for tc in tool_calls:
            result.append({
                "role": "model",
                "parts": [{"functionCall": {"name": tc["name"], "args": tc["args"]}}],
            })
            result.append({
                "role": "user",
                "parts": [{"functionResponse": {"name": tc["name"], "response": {"result": tc["result"]}}}],
            })
        return result

    if provider == "anthropic":
        # Anthropic: one assistant with all tool_uses, one user with all tool_results
        assistant_content = [
            {"type": "tool_use", "id": tc["id"], "name": tc["name"], "input": tc["args"]}
            for tc in tool_calls
        ]
        user_content = [
            {"type": "tool_result", "tool_use_id": tc["id"], "content": tc["result"]}
            for tc in tool_calls
        ]
        return [
            {"role": "assistant", "content": assistant_content},
            {"role": "user", "content": user_content},
        ]

    # OpenAI / DeepSeek: ONE assistant message with ALL tool_calls
    assistant_message = {
        "role": "assistant",
        "content": None,
        "tool_calls": [
            {
                "id": tc["id"],
                "type": "function",
                "function": {"name": tc["name"], "arguments": json.dumps(tc["args"])},
            }
            for tc in tool_calls
        ],
    }
    
    # DeepSeek Thinking Mode requires reasoning_content
    if provider == "deepseek" and reasoning_content:
        assistant_message["reasoning_content"] = reasoning_content
    
    # Add individual tool result messages
    tool_messages = [
        {"role": "tool", "tool_call_id": tc["id"], "content": tc["result"]}
        for tc in tool_calls
    ]
    
    return [assistant_message] + tool_messages
```

### Шаг 2: Обновить Creation Space

**Файл:** `backend/app/api/v1/routers/edge_creation_space.py`

Изменить обработку нескольких tool calls (строки 1428-1455):

```python
# Process completed tool calls
if finish_reason == "tool_calls" or tool_calls_in_progress:
    # Collect all tool call results first
    batch_tool_calls = []
    
    for idx, tc in tool_calls_in_progress.items():
        try:
            tool_args = json.loads(tc["arguments"]) if tc["arguments"] else {}
        except json.JSONDecodeError:
            tool_args = {}

        yield f"data: {json.dumps({'type': 'tool_call_update', 'name': tc['name'], 'query': tool_args.get('query', '')})}\n\n"

        result, event = await _execute_tool(
            db, workspace_id, client, tc["name"], tool_args, session_id
        )

        if event:
            yield f"data: {json.dumps(event)}\n\n"

        yield f"data: {json.dumps({'type': 'tool_result', 'name': tc['name'], 'success': 'error' not in result.lower()})}\n\n"

        batch_tool_calls.append({
            "id": tc["id"],
            "name": tc["name"],
            "args": tool_args,
            "result": result,
        })

    # Add all tool calls as ONE batch (critical for DeepSeek Reasoner)
    if batch_tool_calls:
        tool_result_messages = client.build_batch_tool_result_messages(
            provider,
            batch_tool_calls,
            reasoning_content=reasoning_content if provider == "deepseek" else None,
        )
        messages.extend(tool_result_messages)
        reasoning_content = ""  # Reset after use

    if tool_calls_in_progress:
        continue
```

### Шаг 3: Обновить File Finder (опционально)

**Файл:** `backend/app/api/v1/routers/edge_file_finder.py`

Та же проблема существует и там. Применить аналогичное исправление для множественных tool calls.

---

## Сводка изменений

| Файл | Изменение |
|------|-----------|
| `backend/app/services/ai_client.py` | Добавить метод `build_batch_tool_result_messages` |
| `backend/app/api/v1/routers/edge_creation_space.py` | Использовать batch обработку для нескольких tool calls |
| `backend/app/api/v1/routers/edge_file_finder.py` | Аналогичное исправление для batch tool calls |

---

## Результат

После исправления:

- Один ответ LLM с N tool calls создаёт 1 assistant message + N tool messages
- `reasoning_content` корректно включается в единственное assistant message
- DeepSeek Reasoner работает стабильно с множественными tool calls
- Другие провайдеры (OpenAI, Anthropic, Google) также работают корректно
