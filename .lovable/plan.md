

# План: Автоматическая очистка зависших File Finder jobs при запуске

## Проблема

При перезапуске бэкенда (сборка, рестарт контейнера) все фоновые процессы File Finder прерываются, но записи в базе остаются со статусом `pending` или `processing`. При следующем нажатии "Завершить" UI находит эти "зависшие" jobs и пытается восстановить сессию, хотя LLM уже не работает.

## Решение

Добавить автоматическую очистку зависших jobs в lifespan функцию FastAPI - при каждом запуске сервера все jobs в статусе `pending` или `processing` будут помечены как `failed`.

## Изменения

### 1. Модели: Экспортировать FileFinderJob

**Файл:** `backend/app/db/models/__init__.py`

Добавить импорт и экспорт модели `FileFinderJob`:

```python
from app.db.models.file_finder_job import FileFinderJob

__all__ = [
    # ... существующие модели
    "FileFinderJob",
]
```

### 2. Main: Добавить очистку в lifespan

**Файл:** `backend/app/main.py`

Добавить функцию очистки и вызвать её при старте:

```python
from datetime import datetime, timezone

from sqlalchemy import or_, update

from app.db.models import FileFinderJob
from app.db.session import SessionLocal


async def cleanup_stale_file_finder_jobs():
    """Mark any pending/processing file finder jobs as failed on startup.
    
    These jobs were interrupted by server restart and will never complete.
    """
    async with SessionLocal() as session:
        result = await session.execute(
            update(FileFinderJob)
            .where(
                or_(
                    FileFinderJob.status == "pending",
                    FileFinderJob.status == "processing"
                )
            )
            .values(
                status="failed",
                error_message="Job interrupted by server restart",
                updated_at=datetime.now(timezone.utc),
            )
        )
        await session.commit()
        
        if result.rowcount > 0:
            logger.info(f"Cleaned up {result.rowcount} stale file finder job(s)")


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Manage application lifespan - startup and shutdown events."""
    # Startup
    logger.info("Starting application...")
    await cleanup_stale_file_finder_jobs()  # Добавить вызов
    start_scheduler()
    yield
    # Shutdown
    logger.info("Shutting down application...")
    stop_scheduler()
```

## Логика работы

```text
Запуск сервера:
1. FastAPI вызывает lifespan()
2. cleanup_stale_file_finder_jobs() выполняет UPDATE
3. Все jobs со статусом pending/processing → failed
4. Логируется количество очищенных jobs
5. Продолжается обычный запуск

При нажатии "Завершить":
1. check-active-file-finder не находит активных jobs
2. Wizard открывается на шаге выбора метода
3. Пользователь может начать новый поиск
```

## Затронутые файлы

| Файл | Изменение |
|------|-----------|
| `backend/app/db/models/__init__.py` | Добавить экспорт FileFinderJob |
| `backend/app/main.py` | Добавить cleanup_stale_file_finder_jobs() и вызов в lifespan |

## Преимущества

1. **Автоматическая очистка** - не нужно вручную выполнять SQL
2. **Логирование** - видно сколько jobs было очищено
3. **Корректный error_message** - понятно почему job failed
4. **Минимальные изменения** - всего 2 файла

