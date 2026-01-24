

# План: Исправление URL для SSE endpoint

## Проблема

Ошибка `{"detail":"Not Found"}` возникает из-за неправильного формирования URL в функции `streamFileFinderStatus`:

```typescript
// Текущий код (TaskSubmissionWizard.tsx, строка 271-274)
const baseUrl = import.meta.env.VITE_API_URL || '';
const response = await fetch(`${baseUrl}/api/v1/edge/stream-file-finder-status`, ...);
```

**Проблема:** `VITE_API_URL` уже содержит `/api/v1` (согласно `client.ts`), и код добавляет `/api/v1` повторно.

Пример формируемого URL:
- `https://dev.swifttask.ru/api/v1/api/v1/edge/stream-file-finder-status` — дублированный путь

## Решение

Использовать такую же логику формирования URL как в `api` клиенте — `VITE_API_URL` уже содержит `/api/v1`, поэтому endpoint должен быть `/edge/stream-file-finder-status`.

## Изменения

**Файл:** `src/components/TaskSubmissionWizard.tsx`

**Строки 271-274:**

```typescript
// Было:
const baseUrl = import.meta.env.VITE_API_URL || '';
// ...
const response = await fetch(`${baseUrl}/api/v1/edge/stream-file-finder-status`, {

// Станет:
const API_URL = (import.meta.env.VITE_API_URL || 'https://dev.swifttask.ru/api/v1').replace(/^['"]+|['"]+$/g, '');
// ...
const response = await fetch(`${API_URL}/edge/stream-file-finder-status`, {
```

Это обеспечит корректный URL:
- `https://dev.swifttask.ru/api/v1/edge/stream-file-finder-status`

## Затронутые файлы

| Файл | Изменение |
|------|-----------|
| `src/components/TaskSubmissionWizard.tsx` | Исправить формирование URL для SSE endpoint (строки 271-274) |

