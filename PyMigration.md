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
    main.py 
    core/
      config.py          # env, secrets, CORS
      security.py        # JWT, auth helpers
      deps.py            # dependency injection (db, current user)
    db/
      session.py         # async engine + session
      models/            # SQLAlchemy models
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

# Реализовано
# [x] backend/app/main.py — FastAPI приложение с подключением auth роутов.
# [x] backend/app/core/config.py — конфигурация env (DATABASE_URL, JWT).
# [x] backend/app/core/security.py — хэш паролей + JWT токены.
# [x] backend/app/core/deps.py — зависимости: БД, текущий пользователь, проверки ролей.
# [x] backend/app/db/session.py — async SQLAlchemy сессия.
# [x] backend/app/db/models/* — модели для workspaces, workspace_members, user_roles,
#     profiles, invitations, workspace_secrets + auth_credentials.
# [x] backend/app/schemas/auth.py — схемы входа/регистрации/приглашений.
# [x] backend/app/api/v1/routers/auth.py — auth endpoints (login/register/refresh/logout,
#     создание workspace супер-админом, приглашения админов/исполнителей).
# [x] backend/app/api/v1/routers/workspaces.py — список workspace, участники, приглашение в workspace.
# [x] backend/app/schemas/workspace.py — схемы workspace и участников.
# [x] backend/app/api/v1/routers/profiles.py — профили пользователей (me и список по workspace).
# [x] backend/app/schemas/profile.py — схемы профилей.
# [x] backend/app/api/v1/routers/workspace_secrets.py — запись и получение workspace секретов.
# [x] backend/app/schemas/workspace_secret.py — схемы запросов для workspace секретов.
# [x] backend/app/services/ai_client.py — клиент LLM (OpenAI/DeepSeek) с логированием токенов.
# [x] backend/app/api/v1/routers/ai_client.py — endpoints /chat и /changeModel для работы с LLM настройками.
# [x] backend/app/db/models/ai_model_setting.py — модель ai_model_settings.
# [x] backend/app/db/models/token_usage_log.py — модель token_usage_logs.
# [x] backend/app/schemas/ai.py — схемы запросов для AI endpoints.
# [x] BE-MIG-01 — поддержка legacy secret keys для GitHub/GitLab/DeepSeek и fallback GITLAB_BASE_URL.
# [x] BE-MIG-02 — общий cron-guard для scheduler endpoints (CRON_SECRET + super_admin).
# [x] BE-MIG-03 — добавлен edge router /api/v1/edge/* для git parity (repos/branches/commits/commit-files) с проверкой workspace membership.
# [x] BE-MIG-04 — AI: добавлен /api/v1/edge/estimate-task-hours с AIClient и проверками workspace membership.
# [x] BE-MIG-05 — AI: добавлен /api/v1/edge/estimate-commit-hours для авто-подсчета времени по коммитам и записи задач.
# [x] BE-MIG-06 — Scheduler: добавлен /api/v1/edge/auto-time-scheduler для обхода workspaces и запуска estimate-commit-hours на вчерашнюю дату.
# [x] BE-MIG-07 — Daily summary: добавлен /api/v1/edge/summarize-daily-work (сбор коммитов+diff → daily_summaries cache).
# [x] BE-MIG-08 — Scheduler: добавлен /api/v1/edge/daily-summary-scheduler для обхода workspaces и запуска summarize-daily-work на текущую дату.
# [x] BE-MIG-10 — AI: добавлен /api/v1/edge/chat-about-commits для чата по списку коммитов.
# [x] BE-MIG-12 — Documentation: добавлен /api/v1/edge/update-documentation (сканирование коммитов → очередь).
# [x] BE-MIG-13 — Documentation: добавлен /api/v1/edge/process-documentation-queue (обработка 1 элемента очереди → запись в Documentation → index).
# [x] BE-MIG-14 — Documentation: добавлен /api/v1/edge/full-project-documentation (полный скан → очередь).
# [x] BE-MIG-15 — Documentation: добавлен /api/v1/edge/index-documentation (эмбеддинги для Documentation/*.txt → documentation_embeddings).
# [x] BE-MIG-16 — Documentation RAG: добавлен /api/v1/edge/documentation-chat (поиск по documentation_embeddings + LLM ответ).
# [x] BE-MIG-17 — Scheduler: добавлен /api/v1/edge/ai-writer-scheduler для запуска update-documentation по всем активным workspace с включенным AI Writer.
# [x] BE-MIG-19 — Admin: добавлен /api/v1/edge/delete-user для soft delete пользователя (is_active=false) и очистки membership/roles/profiles/invitations.
# [x] BE-MIG-21 — Compat: добавлен /api/v1/edge/verify-code-with-ai с поддержкой Authorization header и совместимым payload.

# Новые файлы (не указаны в архитектуре) и назначение
# - backend/app/api/v1/api.py — агрегатор роутов v1.
# - backend/app/db/models/auth_credentials.py — отдельная таблица для логина/пароля.
# - backend/app/api/v1/routers/workspaces.py — базовые workspace CRUD и ACL.
# - backend/app/schemas/workspace.py — DTO для workspace API.
# - backend/app/api/v1/routers/profiles.py — API для профилей пользователей.
# - backend/app/schemas/profile.py — DTO для профилей пользователей.

## Таблицы/схемы, используемые в Edge Functions
Нужно обеспечить доступ **без Supabase REST** через ORM/SQL:
- `workspace_members`, `workspace_secrets`, `workspaces`, `user_roles`
- `profiles`, `tasks`, `verification_jobs`
- `ai_model_settings`, `token_usage_logs`, `ai_writer_settings`
- `documentation_updates`, `documentation_queue`, `documentation_embeddings`
- `daily_summaries`, `auth_credentials`
- RPC: `increment_monthly_safety_scores` (Postgres function)

## Auth и авторизация (FastAPI)
Текущая фронтенд-логика завязана на `supabase.auth.*`. При миграции **Supabase Auth не используется**.

Рекомендуемая модель:
- **JWT** (access + refresh) с хранением в HTTP-only cookies или localStorage.
- Таблица `users` + `password_hash`, связь с `profiles`.
- Роли `admin` и `user` в `user_roles`, флаг `is_super_admin` в `auth_credentials`.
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
| `get-github-commits` | `app/api/v1/routers/edge_git.py` | `POST /api/v1/edge/get-github-commits` |
| `get-gitlab-commits` | `app/api/v1/routers/edge_git.py` | `POST /api/v1/edge/get-gitlab-commits` |
| `get-commit-files` | `app/api/v1/routers/edge_git.py` | `POST /api/v1/edge/get-commit-files` |
| `get-github-branches` | `app/api/v1/routers/edge_git.py` | `POST /api/v1/edge/get-github-branches` |
| `get-gitlab-branches` | `app/api/v1/routers/edge_git.py` | `POST /api/v1/edge/get-gitlab-branches` |
| `get-gitlab-repos` | `app/api/v1/routers/edge_git.py` | `POST /api/v1/edge/get-gitlab-repos` |
| `estimate-task-hours` | `app/api/v1/routers/edge_estimate_task_hours.py` | `POST /api/v1/edge/estimate-task-hours` |
| `estimate-commit-hours` | `app/api/v1/routers/edge_estimate_commit_hours.py` | `POST /api/v1/edge/estimate-commit-hours` |
| `tasks-knowledge-chat` | `app/api/v1/routers/edge_tasks_knowledge_chat.py` | `POST /api/v1/edge/tasks-knowledge-chat` |
| `documentation-chat` | `app/api/v1/routers/edge_documentation_chat.py` | `POST /api/v1/edge/documentation-chat` |
| `index-documentation` | `app/api/v1/routers/edge_index_documentation.py` | `POST /api/v1/edge/index-documentation` |
| `update-documentation` | `app/api/v1/routers/edge_update_documentation.py` | `POST /api/v1/edge/update-documentation` |
| `process-documentation-queue` | `app/api/v1/routers/edge_process_documentation_queue.py` | `POST /api/v1/edge/process-documentation-queue` |
| `full-project-documentation` | `app/api/v1/routers/edge_full_project_documentation.py` | `POST /api/v1/edge/full-project-documentation` |
| `daily-summary-scheduler` | `app/api/v1/routers/edge_daily_summary_scheduler.py` | `POST /api/v1/edge/daily-summary-scheduler` |
| `summarize-daily-work` | `app/api/v1/routers/edge_summarize_daily_work.py` | `POST /api/v1/edge/summarize-daily-work` |
| `auto-time-scheduler` | `app/api/v1/routers/edge_auto_time_scheduler.py` | `POST /api/v1/edge/auto-time-scheduler` |
| `ai-writer-scheduler` | `app/api/v1/routers/edge_ai_writer_scheduler.py` | `POST /api/v1/edge/ai-writer-scheduler` |
| `increment-safety-scores` | `app/api/v1/routers/edge_increment_safety_scores.py` | `POST /api/v1/edge/increment-safety-scores` |
| `start-verification` | `app/api/v1/routers/edge_verification.py` | `POST /api/v1/edge/start-verification` |
| `check-verification` | `app/api/v1/routers/edge_verification.py` | `POST /api/v1/edge/check-verification` |
| `continue-verification-chat` | `app/api/v1/routers/edge_verification.py` | `POST /api/v1/edge/continue-verification-chat` |
| `verify-code-with-ai` | `app/api/v1/routers/edge_verify_code_with_ai.py` | `POST /api/v1/edge/verify-code-with-ai` |
| `change-user-password` | `app/api/v1/routers/edge_change_user_password.py` | `POST /api/v1/edge/change-user-password` |
| `delete-user` | `app/api/v1/routers/edge_delete_user.py` | `POST /api/v1/edge/delete-user` |
| `chat-about-commits` | `app/api/v1/routers/edge_chat_about_commits.py` | `POST /api/v1/edge/chat-about-commits` |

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
- `supabase.from('tasks')...` → `POST /api/v1/tasks/list`, `POST /api/v1/tasks/get`, `POST /api/v1/tasks/create`, `POST /api/v1/tasks/update`, `POST /api/v1/tasks/delete`
- `supabase.from('profiles')...` → `GET /api/v1/profiles/me`, `PATCH /api/v1/profiles/me`, `GET /api/v1/profiles/workspace/{workspace_id}`
- `supabase.from('workspace_members')...` → `GET /api/v1/workspaces/{workspace_id}/members`

## 4) Замена Supabase Functions
Все вызовы `supabase.functions.invoke(...)` заменить на обычные POST:
- `estimate-task-hours` → `POST /api/v1/edge/estimate-task-hours`
- `summarize-daily-work` → `POST /api/v1/edge/summarize-daily-work`
- `tasks-knowledge-chat` → `POST /api/v1/edge/tasks-knowledge-chat`
- `get-gitlab-repos` → `POST /api/v1/edge/get-gitlab-repos` (или `/api/v1/git-providers/repos` для нового клиента)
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
3. Перенести `supabase.functions.invoke` на `/api/v1/edge/*` (или новые `/api/v1/git-providers/*`).
4. Перевести фоновые задачи (verification, docs, summaries).
5. Удалить supabase-js из фронта.

---

# Дополнительные замечания
- **CORS**: на FastAPI должны быть те же origin’ы, что и сейчас (`swifttask.ru`).
- **Workspace isolation**: каждый API endpoint обязан проверять `workspace_id`.
- **AI ключи**: использовать `workspace_secrets` вместо глобальных env, как в Edge Functions.
- **Rate limits**: для OpenAI/DeepSeek добавить retry/backoff (как в `estimate-commit-hours`).

## Логи изменений
- 2025-12-24: добавлен сервис `backend/app/services/git_providers.py` и API endpoints `/git-providers/repos`, `/git-providers/commits`, `/git-providers/file` для GitHub/GitLab.
- 2025-12-25: ✅ реализованы endpoints `/tasks/*` (create/list/get/update/delete), ✅ добавлены model/schema/service/router, ✅ таблица `public.tasks` используется как есть, ✅ поддержаны поля title/description/status/assigned_to/priority/deadline и git/ai поля.
- 2025-12-26: ✅ добавлен endpoint `/tasks/verify-code-with-ai`, ✅ доработаны `AIClient.chat_json` и `GitProviderService.get_commit_meta`, ✅ добавлена документация `Documentation/tasks_verify_code_with_ai.txt`.
- 2025-12-27: ✅ добавлен endpoint `/edge/tasks-knowledge-chat`, ✅ реализована загрузка задач/профилей по workspace и AI-чат `tasks_knowledge_chat`, ✅ добавлена документация `Documentation/edge_tasks_knowledge_chat.txt`.
- 2025-12-28: ✅ добавлены endpoints `/edge/start-verification`, `/edge/check-verification`, `/edge/continue-verification-chat`, ✅ добавлена модель `VerificationJob`, ✅ добавлена документация в `Documentation/edge_*verification*.txt`.
- 2025-12-29: ✅ добавлен endpoint `/edge/change-user-password`, ✅ обновление `auth_credentials.password_hash` через `hash_password`, ✅ добавлена документация `Documentation/edge_change_user_password.txt`.
- 2025-12-30: ✅ добавлен cron endpoint `/edge/increment-safety-scores`, ✅ выполнен вызов SQL функции `public.increment_monthly_safety_scores()` через SQLAlchemy, ✅ добавлена документация `Documentation/edge_increment_safety_scores.txt`.
