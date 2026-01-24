

# План: Исправления по отчету File Finder AI агента

## Выявленные проблемы

AI агент протестировал все инструменты и нашёл следующие недостатки:

| Инструмент | Проблема |
|------------|----------|
| `get_employee_commits` | SHA коммитов собирается, но **не выводится** в текстовом ответе |
| `get_file_history` | SHA коммитов **не запрашивается** из API и не выводится |
| `get_commit_details` | Требует SHA, но его сложно получить из других инструментов |

## Критические исправления

### 1. Добавить SHA в вывод `get_employee_commits`

**Файл:** `backend/app/api/v1/routers/edge_file_finder.py`
**Строки:** 526-540

Текущий вывод:
```
  • commit message (2024-01-15)
    Файлы: file1.py, file2.py
```

Исправленный вывод:
```
  • [abc123f] commit message (2024-01-15)
    Файлы: file1.py, file2.py
```

Изменение: добавить `commit.get("sha", "")[:7]` в формат строки.

---

### 2. Добавить SHA в `get_file_history`

**Файл:** `backend/app/services/git_providers.py`
**Метод:** `get_file_contributors` (строки 1879-1940)

Текущий возврат:
```python
{
    "author": "...",
    "date": "...",
    "message": "..."
}
```

Исправленный возврат:
```python
{
    "sha": commit.get("sha", "") or commit.get("id", ""),  # GitHub: sha, GitLab: id
    "author": "...",
    "date": "...",
    "message": "..."
}
```

**Файл:** `backend/app/api/v1/routers/edge_file_finder.py`
**Функция:** `_execute_get_file_history` (строки 631-649)

Текущий вывод:
```
1. Author Name (2024-01-15)
   Commit message here
```

Исправленный вывод:
```
1. [abc123f] Author Name (2024-01-15)
   Commit message here
```

---

### 3. Добавить SHA в вывод `get_file_blame`

**Файл:** `backend/app/services/git_providers.py`
**Метод:** `get_file_contributors` (строки 1879-1940)

Добавить `sha` в возвращаемый словарь (см. пункт 2).

**Файл:** `backend/app/api/v1/routers/edge_file_finder.py`
**Функция:** `_execute_get_file_blame` (строки 543-558)

Текущий вывод:
```
• Author Name (2024-01-15): Commit message
```

Исправленный вывод:
```
• [abc123f] Author Name (2024-01-15): Commit message
```

---

## Дополнительные улучшения (из предложений AI)

### 4. Добавить фильтрацию по типу файлов в `list_repo_files`

**Файл:** `backend/app/api/v1/routers/edge_file_finder.py`

Добавить параметр `extensions` в `LIST_REPO_FILES_TOOL`:
```python
"extensions": {
    "type": "array",
    "items": {"type": "string"},
    "description": "Фильтр по расширениям файлов (например: ['.py', '.ts'])"
}
```

Обновить `_execute_list_repo_files` для фильтрации результатов.

---

### 5. Добавить инструмент `search_files_by_name` (glob-поиск)

Новый инструмент для поиска файлов по имени/паттерну:

```python
SEARCH_FILES_BY_NAME_TOOL = {
    "type": "function",
    "function": {
        "name": "search_files_by_name",
        "description": "Поиск файлов по имени или glob-паттерну (например: '*.test.ts', 'auth*.py')",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Полное имя репозитория"},
                "pattern": {"type": "string", "description": "Glob-паттерн для поиска"},
                "branch": {"type": "string", "default": "main"},
            },
            "required": ["repo", "pattern"],
        },
    },
}
```

Реализация через `list_repo_files` с recursive=True и фильтрацией по fnmatch.

---

### 6. Добавить инструмент `list_branches`

Новый инструмент для получения веток репозитория:

```python
LIST_BRANCHES_TOOL = {
    "type": "function",
    "function": {
        "name": "list_branches",
        "description": "Получить список веток репозитория",
        "parameters": {
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "Полное имя репозитория"},
            },
            "required": ["repo"],
        },
    },
}
```

Использовать существующий метод `list_branches_edge` из `GitProviderService`.

---

## Итоговый список изменений

| Файл | Изменение | Приоритет |
|------|-----------|-----------|
| `backend/app/services/git_providers.py` | Добавить `sha` в возврат `get_file_contributors` | Высокий |
| `backend/app/api/v1/routers/edge_file_finder.py` | Вывод SHA в `_execute_get_employee_commits` | Высокий |
| `backend/app/api/v1/routers/edge_file_finder.py` | Вывод SHA в `_execute_get_file_history` | Высокий |
| `backend/app/api/v1/routers/edge_file_finder.py` | Вывод SHA в `_execute_get_file_blame` | Высокий |
| `backend/app/api/v1/routers/edge_file_finder.py` | Добавить `extensions` в `list_repo_files` | Средний |
| `backend/app/api/v1/routers/edge_file_finder.py` | Новый инструмент `search_files_by_name` | Средний |
| `backend/app/api/v1/routers/edge_file_finder.py` | Новый инструмент `list_branches` | Низкий |

---

## Ожидаемый результат

После исправлений AI агент сможет:

1. **Получать SHA коммитов** из `get_employee_commits`, `get_file_history`, `get_file_blame`
2. **Использовать SHA** для вызова `get_commit_details` и получения подробной информации
3. **Фильтровать файлы** по расширениям при анализе структуры репозитория
4. **Искать файлы по имени** с использованием glob-паттернов
5. **Видеть ветки** репозитория для работы с feature-branches

Это устранит главную проблему: сейчас агенту сложно связать изменения файлов с конкретными коммитами, потому что SHA не передаётся между инструментами.

