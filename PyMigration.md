# PyMigration: архитектура FastAPI версии Task Manager

## Цель
Перенести текущие Supabase Edge Functions на Python/FastAPI, используя Supabase **только** как Postgres-хостинг (без Supabase REST/Functions). Вся логика из Edge Functions должна переехать в FastAPI.

## Ключевые принципы новой архитектуры
- **FastAPI как единственный backend API** (REST + фоновые задачи).
- **Postgres напрямую** через async SQLAlchemy/asyncpg (без Supabase REST).
- **Единая модель auth/ACL** в FastAPI (JWT + роли/воркспейсы).
- **Изоляция данных по workspace** во всех запросах.
- **Фоновые операции** (AI, индексация документации, cron) вынесены в очередь задач (Celery/RQ/Arq) + планировщик (APScheduler или cron + HTTP).

## Предлагаемая структура проекта (FastAPI)
```
backend/
  app/
    main.py [x]
    core/
      config.py  [x]        # env, secrets, CORS
      security.py [x]       # JWT, auth helpers
      deps.py  [x]          # dependency injection (db, current user)
    db/
      session.py  [x]       # async engine + session
      models/   [x]         # SQLAlchemy models
      migrations/        # Alembic
    schemas/             # Pydantic DTO
    services/
      ai_client.py       # OpenAI/DeepSeek унификация (аналог _shared/ai-client)
      git_providers.py   # GitLab/GitHub abstraction (аналог _shared/workspace-utils)
      workspace.py       # workspace context, secrets, providers
      documentation.py   # генерация/индексация/семантический поиск
      verification.py    # проверки задач
    api/
      v1/
        routers/
          ...            # роуты по Edge Functions (см. таблицу ниже)
    workers/
      tasks.py           # Celery/RQ задания
      scheduler.py       # APScheduler / cron job triggers
    utils/
      cors.py
      encoding.py
```

## Реализовано (чеклист)
- [x] `backend/app/main.py` — точка входа FastAPI, подключение роутеров.
- [x] `backend/app/core/config.py` — настройки окружения (DATABASE_URL, JWT, тайминги).
- [x] `backend/app/core/security.py` — хеширование паролей и JWT токены.
- [x] `backend/app/core/deps.py` — dependency injection (текущий пользователь, доступ к БД).
- [x] `backend/app/db/session.py` — async SQLAlchemy engine + session.
- [x] `backend/app/db/models/base.py` — базовый DeclarativeBase.
- [x] `backend/app/db/models/models.py` — ORM-модели для `workspaces`, `workspace_members`, `workspace_secrets`, `user_roles`, `profiles`, `invitations`, а также `auth.users`.
- [x] `backend/app/db/models/__init__.py` — удобные экспорты моделей.
- [x] `backend/app/schemas/auth.py` — Pydantic схемы для auth/инвайтов/workspace.
- [x] `backend/app/api/v1/routers/auth.py` — endpoints регистрации/логина/refresh/logout, создание workspace и инвайтов.
- [x] `backend/app/__init__.py` и `backend/app/api/__init__.py` и `backend/app/api/v1/__init__.py` — инициализация Python пакетов (нужны для корректных импортов).
- [x] `backend/requirements.txt` — зависимости backend (FastAPI, SQLAlchemy, asyncpg, JWT, bcrypt).
- [x] `.env` — добавлен `DATABASE_URL` и `JWT_SECRET_KEY` для локального запуска backend.

## Таблицы/схемы, используемые в Edge Functions
Нужно обеспечить доступ **без Supabase REST** через ORM/SQL:
- `workspace_members`, `workspace_secrets`, `workspaces`, `user_roles`
- `profiles`, `tasks`, `verification_jobs`
- `ai_model_settings`, `token_usage_logs`, `ai_writer_settings`
- `documentation_updates`, `documentation_queue`, `documentation_embeddings`
- `daily_summaries`
- RPC: `increment_monthly_safety_scores` (Postgres function)

## Auth и авторизация (FastAPI)
Текущая фронтенд-логика завязана на `supabase.auth.*`. При миграции **Supabase Auth не используется**.

Рекомендуемая модель:
- **JWT** (access + refresh) с хранением в HTTP-only cookies или localStorage.
- Таблица `users` + `password_hash`, связь с `profiles`.
- Роли `super_admin`, `workspace_admin`, `admin`, `member` в `user_roles`.
- Везде проверка принадлежности к workspace (`workspace_members`).

## AI/LLM интеграции
Создать `services/ai_client.py` на основе логики `_shared/ai-client.ts`:
- Провайдеры: OpenAI/DeepSeek
- Модели: `gpt-5.1-codex-max`, `gpt-5-mini`, `deepseek-chat`, `deepseek-reasoner`
- Логирование usage в `token_usage_logs` + workspace context

## Git интеграции
Создать `services/git_providers.py`:
- Единый интерфейс: repos/branches/commits/diff/file content
- Приоритет GitLab > GitHub (как сейчас)

## Фоновые задачи/cron
Большие операции вынести в очередь:
- `start-verification` (background AI review)
- `full-project-documentation` (массовое сканирование)
- `process-documentation-queue`
- `estimate-commit-hours` и `summarize-daily-work` по расписанию

Схема:
- FastAPI API ставит задание в очередь
- Worker обрабатывает
- Прогресс хранится в таблицах (`documentation_updates`, `verification_jobs`, и т.д.)

---

# Соответствие Edge Functions → FastAPI `.py`
**Требование:** каждый `.py` файл соответствует одной Edge Function.

| Edge Function | FastAPI файл | Основной endpoint |
| --- | --- | --- |
| `get-github-commits` | `app/api/v1/routers/get_github_commits.py` | `POST /api/v1/get-github-commits` |
| `get-gitlab-commits` | `app/api/v1/routers/get_gitlab_commits.py` | `POST /api/v1/get-gitlab-commits` |
| `get-commit-files` | `app/api/v1/routers/get_commit_files.py` | `POST /api/v1/get-commit-files` |
| `get-github-branches` | `app/api/v1/routers/get_github_branches.py` | `POST /api/v1/get-github-branches` |
| `get-gitlab-branches` | `app/api/v1/routers/get_gitlab_branches.py` | `POST /api/v1/get-gitlab-branches` |
| `get-gitlab-repos` | `app/api/v1/routers/get_gitlab_repos.py` | `POST /api/v1/get-gitlab-repos` |
| `estimate-task-hours` | `app/api/v1/routers/estimate_task_hours.py` | `POST /api/v1/estimate-task-hours` |
| `estimate-commit-hours` | `app/api/v1/routers/estimate_commit_hours.py` | `POST /api/v1/estimate-commit-hours` |
| `tasks-knowledge-chat` | `app/api/v1/routers/tasks_knowledge_chat.py` | `POST /api/v1/tasks-knowledge-chat` |
| `documentation-chat` | `app/api/v1/routers/documentation_chat.py` | `POST /api/v1/documentation-chat` |
| `index-documentation` | `app/api/v1/routers/index_documentation.py` | `POST /api/v1/index-documentation` |
| `update-documentation` | `app/api/v1/routers/update_documentation.py` | `POST /api/v1/update-documentation` |
| `process-documentation-queue` | `app/api/v1/routers/process_documentation_queue.py` | `POST /api/v1/process-documentation-queue` |
| `full-project-documentation` | `app/api/v1/routers/full_project_documentation.py` | `POST /api/v1/full-project-documentation` |
| `daily-summary-scheduler` | `app/api/v1/routers/daily_summary_scheduler.py` | `POST /api/v1/daily-summary-scheduler` |
| `summarize-daily-work` | `app/api/v1/routers/summarize_daily_work.py` | `POST /api/v1/summarize-daily-work` |
| `auto-time-scheduler` | `app/api/v1/routers/auto_time_scheduler.py` | `POST /api/v1/auto-time-scheduler` |
| `ai-writer-scheduler` | `app/api/v1/routers/ai_writer_scheduler.py` | `POST /api/v1/ai-writer-scheduler` |
| `increment-safety-scores` | `app/api/v1/routers/increment_safety_scores.py` | `POST /api/v1/increment-safety-scores` |
| `start-verification` | `app/api/v1/routers/start_verification.py` | `POST /api/v1/start-verification` |
| `check-verification` | `app/api/v1/routers/check_verification.py` | `POST /api/v1/check-verification` |
| `continue-verification-chat` | `app/api/v1/routers/continue_verification_chat.py` | `POST /api/v1/continue-verification-chat` |
| `verify-code-with-ai` | `app/api/v1/routers/verify_code_with_ai.py` | `POST /api/v1/verify-code-with-ai` |
| `change-user-password` | `app/api/v1/routers/change_user_password.py` | `POST /api/v1/change-user-password` |
| `delete-user` | `app/api/v1/routers/delete_user.py` | `POST /api/v1/delete-user` |
| `chat-about-commits` | `app/api/v1/routers/chat_about_commits.py` | `POST /api/v1/chat-about-commits` |

> Примечание: названия роутов можно сохранить **1:1**, чтобы минимизировать изменения фронтенда.

---

# План миграции фронтенда (Supabase → FastAPI)

## 1) Слой API клиента
Создать новый клиент `src/integrations/api/client.ts`:
- `baseURL = https://<fastapi-host>/api/v1`
- перехватчик для `Authorization: Bearer <access_token>`
- единый метод `api.post('/estimate-task-hours', payload)`

## 2) Auth
Заменить `supabase.auth.*` на собственные endpoints:
- `POST /auth/register`
- `POST /auth/login`
- `POST /auth/refresh`
- `POST /auth/logout`

Хранение токена:
- предпочтительно **httpOnly cookies** (менее XSS-рисков),
- либо localStorage (как сейчас, но менее безопасно).

Обновить хуки:
- `src/hooks/useAuth.ts`
- `src/hooks/useUserRole.ts`
- `src/hooks/useWorkspace.ts`

## 3) Замена Supabase `.from(...)`
Все прямые запросы к таблицам заменить на API:
- `supabase.from('tasks')...` → `GET /tasks`, `POST /tasks`, `PATCH /tasks/{id}`
- `supabase.from('profiles')...` → `GET /profiles`, `PATCH /profiles/{id}`
- `supabase.from('workspace_members')...` → `GET /workspaces/{id}/members`

## 4) Замена Supabase Functions
Все вызовы `supabase.functions.invoke(...)` заменить на обычные POST:
- `estimate-task-hours` → `POST /api/v1/estimate-task-hours`
- `summarize-daily-work` → `POST /api/v1/summarize-daily-work`
- `tasks-knowledge-chat` → `POST /api/v1/tasks-knowledge-chat`
- …и т.д. согласно таблице выше.

## 5) Реалтайм
Если используете Supabase Realtime (`supabase.channel`) — заменить на:
- WebSocket API от FastAPI (например, `ws://.../ws/tasks`),
- либо polling/long-polling (если realtime не критичен).

## 6) ENV/конфиги
Обновить `.env` фронтенда:
- `VITE_API_URL` вместо `SUPABASE_URL`
- удалить `SUPABASE_PUBLISHABLE_KEY`

## 7) Этапы миграции (рекомендуемый порядок)
1. Поднять FastAPI с auth и базовыми CRUD (tasks, profiles, workspaces).
2. Перевести фронтенд auth.
3. Перенести `supabase.functions.invoke` на `/api/v1/*`.
4. Перевести фоновые задачи (verification, docs, summaries).
5. Удалить supabase-js из фронта.

---

# Дополнительные замечания
- **CORS**: на FastAPI должны быть те же origin’ы, что и сейчас (`swifttask.ru`).
- **Workspace isolation**: каждый API endpoint обязан проверять `workspace_id`.
- **AI ключи**: использовать `workspace_secrets` вместо глобальных env, как в Edge Functions.
- **Rate limits**: для OpenAI/DeepSeek добавить retry/backoff (как в `estimate-commit-hours`).
