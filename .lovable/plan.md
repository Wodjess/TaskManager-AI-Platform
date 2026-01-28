
# План исправления критической ошибки: Бинарные файлы в GitLab

## Критическая проблема

При коммите файлов в GitLab, бинарные файлы (PDF, DOCX, XLSX) декодируются как UTF-8 текст вместо передачи в формате base64. Это приводит к **полному повреждению** загруженных документов.

## Текущий код (ОШИБКА)

**Файл:** `backend/app/services/git_providers.py`, строки 2343-2351

```python
# Build actions for commit
actions = []
for f in files:
    actions.append({
        "action": "create",
        "file_path": f["path"],
        # ОШИБКА: декодируем base64 в UTF-8, затем говорим GitLab что это текст
        "content": base64.b64decode(f["content_b64"]).decode("utf-8", errors="replace") if f.get("encoding") == "base64" else f["content_b64"],
        "encoding": "text",  # ← GitLab ожидает текст, но мы дали испорченные байты
    })
```

## Почему это ломает файлы

1. PDF/DOCX/XLSX — это **бинарные** форматы
2. `decode("utf-8", errors="replace")` заменяет невалидные байты на символ `�`
3. При сохранении в Git структура файла разрушается
4. Файлы становятся нечитаемыми

## Исправление

```python
# Build actions for commit
actions = []
for f in files:
    actions.append({
        "action": "create",
        "file_path": f["path"],
        "content": f["content_b64"],  # Передаём base64 строку напрямую
        "encoding": "base64",          # GitLab сам декодирует на сервере
    })
```

## Дополнительные улучшения

### 1. Перенос импорта `re` в начало файла

**Файл:** `backend/app/api/v1/routers/edge_file_upload.py`

```python
# Добавить в начало файла (после строки 7):
import re
```

И убрать `import re` из строки 271 внутри функции.

### 2. Добавить cleanup для stale jobs (опционально)

По аналогии с `edge_file_finder.py`, добавить функцию очистки job'ов старше 1 часа в статусе `pending` или `processing`.

## Файлы для изменения

| Файл | Изменение |
|------|-----------|
| `backend/app/services/git_providers.py` | Исправить encoding в `_commit_files_gitlab` |
| `backend/app/api/v1/routers/edge_file_upload.py` | Перенести `import re` в начало |

## Проверка после исправления

1. Загрузить PDF файл через интерфейс
2. Проверить что задача завершилась успешно
3. Открыть репозиторий "Uploaded Files" в GitLab
4. Скачать загруженный PDF
5. Убедиться что файл открывается и читается корректно

## Время на исправление

~5 минут на правку кода + тестирование
