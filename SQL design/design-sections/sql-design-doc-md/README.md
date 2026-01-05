# Design Doc Index — PostgreSQL schema (public)

Это набор markdown-файлов, где **один файл = один раздел design doc**.  
Содержимое отражает **строго то, что присутствует в предоставленном SQL-скрипте** (DDL/DML/проверки existence), без добавления сторонних предположений.

## Оглавление

1. [00-transaction.md](./00-transaction.md) — обёртка транзакции
2. [01-extensions.md](./01-extensions.md) — extensions (`pgcrypto`, `vector`)
3. [02-types.md](./02-types.md) — type `public.app_role`
4. [03-base-tables-auth-workspaces.md](./03-base-tables-auth-workspaces.md) — базовые таблицы: `auth_credentials`, `workspaces`
5. [04-ai-and-documentation-tables.md](./04-ai-and-documentation-tables.md) — AI+docs: `ai_model_settings`, `ai_writer_settings`, `daily_summaries`, `documentation_*`
6. [05-users-roles-invites-kpi-secrets.md](./05-users-roles-invites-kpi-secrets.md) — пользователи/роли/инвайты/KPI/secrets: `invitations`, `profiles`, `user_roles`, `workspace_members`, `workspace_secrets`, `kpi_settings`
7. [06-tasks-token-logs-verification.md](./06-tasks-token-logs-verification.md) — задачи/логи/верификации: `tasks`, `token_usage_logs`, `verification_jobs`
8. [07-embedded-migrations-3-1.md](./07-embedded-migrations-3-1.md) — embedded migrations 3.1 (DDL+DML)
9. [08-embedded-migrations-3-2.md](./08-embedded-migrations-3-2.md) — embedded migrations 3.2 (new addition)
10. [09-indexes.md](./09-indexes.md) — индексы
11. [10-dependency-map.md](./10-dependency-map.md) — карта зависимостей (выведено из FK в скрипте)
12. [11-dml-effects.md](./11-dml-effects.md) — список DML-операций из скрипта (что меняют в данных)

## Нотация

- Если у колонки **нет** `NOT NULL` — она *nullable*.
- Если `DEFAULT` есть, но `NOT NULL` нет — колонка nullable, но при вставке без значения получит default.
- Таблицы/constraints/indexes названы так, как в скрипте.
