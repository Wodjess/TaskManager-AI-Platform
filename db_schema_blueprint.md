# DB Schema Blueprint (exactly as in provided SQL script)

**Schema:** `public`  
**DB:** PostgreSQL  
**Transaction wrapper:** `BEGIN; … COMMIT;`  
**Style:** идемпотентный/безопасный (много `IF NOT EXISTS`, `DO $$ … $$`, `ALTER … IF NOT EXISTS`)

---

## 0) Transaction

Скрипт выполняется в транзакции:

- `BEGIN;`
- … все DDL/DML …
- `COMMIT;`

---

## 0) Extensions

### 0.1 `pgcrypto`
```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;
```
**Использование в скрипте:** `gen_random_uuid()` для `uuid` PK.

### 0.2 `vector`
```sql
CREATE EXTENSION IF NOT EXISTS vector;
```
**Использование в скрипте:** тип `vector(1536)` в `public.documentation_embeddings.embedding`.  
> В комментарии скрипта: если не нужен/не установлен — закомментировать.

---

## 1) Types

### 1.1 `public.app_role` (ENUM)

Создается условно (если не существует в `public`):
```sql
CREATE TYPE public.app_role AS ENUM ('user', 'admin');
```

**Values:** `user`, `admin`

---

## 2) Tables (DDL)

Ниже — *строго то, что задано `CREATE TABLE …` в скрипте* (с теми же DEFAULT/CHECK/FK/UNIQUE), а доп. изменения — в разделе **3) Embedded migrations**.

---

### 2.1 `public.auth_credentials`

```sql
CREATE TABLE IF NOT EXISTS public.auth_credentials ( ... )
```

#### Columns

| Column | Type | NOT NULL | DEFAULT | Notes |
|---|---|:--:|---|---|
| id | uuid | ✅ | gen_random_uuid() | PK |
| email | text | ✅ |  | UNIQUE |
| password_hash | text | ✅ |  |  |
| is_active | boolean | ✅ | true |  |
| is_super_admin | boolean | ✅ | false | ✅ “встроено” в CREATE TABLE |
| created_at | timestamptz | ✅ | now() |  |

#### Constraints
- **PK**: `auth_credentials_pkey (id)`
- **UNIQUE**: `email`

---

### 2.2 `public.workspaces`

```sql
CREATE TABLE IF NOT EXISTS public.workspaces ( ... )
```

#### Columns

| Column | Type | NOT NULL | DEFAULT | Notes |
|---|---|:--:|---|---|
| id | uuid | ✅ | gen_random_uuid() | PK |
| name | text | ✅ |  | UNIQUE |
| description | text |  |  | nullable |
| created_by | uuid | ✅ |  | FK → auth_credentials(id) |
| created_at | timestamptz | ✅ | now() |  |
| updated_at | timestamptz | ✅ | now() |  |
| is_active | boolean | ✅ | true |  |

#### Constraints
- **PK**: `workspaces_pkey (id)`
- **UNIQUE**: `name`
- **FK**: `workspaces_created_by_fkey (created_by) REFERENCES public.auth_credentials(id) ON DELETE RESTRICT`

---

### 2.3 `public.ai_model_settings`

```sql
CREATE TABLE IF NOT EXISTS public.ai_model_settings ( ... )
```

#### Columns

| Column | Type | NOT NULL | DEFAULT | Notes |
|---|---|:--:|---|---|
| id | uuid | ✅ | gen_random_uuid() | PK |
| action_key | text | ✅ |  |  |
| action_name | text | ✅ |  |  |
| model_name | text | ✅ |  |  |
| api_endpoint | text | ✅ | 'https://api.openai.com/v1/chat/completions' |  |
| created_at | timestamptz | ✅ | now() |  |
| updated_at | timestamptz | ✅ | now() |  |
| api_provider | text | ✅ | 'openai' |  |
| workspace_id | uuid |  |  | nullable FK |

#### Constraints
- **PK**: `ai_model_settings_pkey (id)`
- **FK**: `ai_model_settings_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE SET NULL`

---

### 2.4 `public.ai_writer_settings`

```sql
CREATE TABLE IF NOT EXISTS public.ai_writer_settings ( ... )
```

#### Columns

| Column | Type | NOT NULL | DEFAULT | Notes |
|---|---|:--:|---|---|
| id | uuid | ✅ | gen_random_uuid() | PK |
| days_period | integer | ✅ | 7 | CHECK (days_period = ANY (ARRAY[1,3,7])) |
| enabled | boolean | ✅ | true |  |
| created_at | timestamptz |  | now() | nullable |
| updated_at | timestamptz |  | now() | nullable |
| workspace_id | uuid |  |  | UNIQUE, nullable FK |

#### Constraints
- **PK**: `ai_writer_settings_pkey (id)`
- **CHECK**: `days_period = ANY (ARRAY[1,3,7])`
- **UNIQUE**: `workspace_id`
- **FK**: `ai_writer_settings_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE`

---

### 2.5 `public.daily_summaries`

```sql
CREATE TABLE IF NOT EXISTS public.daily_summaries ( ... )
```

#### Columns

| Column | Type | NOT NULL | DEFAULT | Notes |
|---|---|:--:|---|---|
| id | uuid | ✅ | gen_random_uuid() | PK |
| date | date | ✅ |  |  |
| summary_data | jsonb | ✅ |  |  |
| created_at | timestamptz |  | now() | nullable |
| updated_at | timestamptz |  | now() | nullable |
| workspace_id | uuid |  |  | nullable FK |

#### Constraints
- **PK**: `daily_summaries_pkey (id)`
- **FK**: `daily_summaries_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE`

> ⚠️ UNIQUE по `(date, workspace_id)` добавляется **не здесь**, а в разделе 3.2.

---

### 2.6 `public.documentation_embeddings`

```sql
CREATE TABLE IF NOT EXISTS public.documentation_embeddings ( ... )
```

#### Columns

| Column | Type | NOT NULL | DEFAULT | Notes |
|---|---|:--:|---|---|
| id | uuid | ✅ | gen_random_uuid() | PK |
| file_path | text | ✅ |  |  |
| file_sha | text | ✅ |  |  |
| content | text | ✅ |  |  |
| embedding | vector(1536) | ✅ |  | requires extension `vector` |
| created_at | timestamptz | ✅ | now() |  |
| updated_at | timestamptz | ✅ | now() |  |
| workspace_id | uuid |  |  | nullable FK |

#### Constraints
- **PK**: `documentation_embeddings_pkey (id)`
- **FK**: `documentation_embeddings_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE`

> ⚠️ UNIQUE по `(file_path, workspace_id)` добавляется **не здесь**, а в разделе 3.1.

---

### 2.7 `public.documentation_queue`

```sql
CREATE TABLE IF NOT EXISTS public.documentation_queue ( ... )
```

#### Columns

| Column | Type | NOT NULL | DEFAULT | Notes |
|---|---|:--:|---|---|
| id | uuid | ✅ | gen_random_uuid() | PK |
| job_id | uuid | ✅ |  |  |
| file_path | text | ✅ |  |  |
| file_content | text |  |  | nullable |
| repo_name | text | ✅ |  |  |
| branch_name | text | ✅ |  |  |
| commit_sha | text |  |  | nullable |
| status | text | ✅ | 'pending' |  |
| error_message | text |  |  | nullable |
| created_at | timestamptz | ✅ | now() |  |
| started_at | timestamptz |  |  | nullable |
| completed_at | timestamptz |  |  | nullable |
| workspace_id | uuid |  |  | nullable FK |

#### Constraints
- **PK**: `documentation_queue_pkey (id)`
- **FK**: `documentation_queue_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE`

---

### 2.8 `public.documentation_updates`

```sql
CREATE TABLE IF NOT EXISTS public.documentation_updates ( ... )
```

#### Columns

| Column | Type | NOT NULL | DEFAULT | Notes |
|---|---|:--:|---|---|
| id | uuid | ✅ | gen_random_uuid() | PK |
| run_date | timestamptz | ✅ | now() |  |
| files_processed | integer | ✅ | 0 |  |
| files_success | integer | ✅ | 0 |  |
| files_error | integer | ✅ | 0 |  |
| details | jsonb |  |  | nullable |
| created_at | timestamptz | ✅ | now() |  |
| status | text |  | 'pending' | nullable |
| total_files | integer |  | 0 | nullable |
| current_file | text |  |  | nullable |
| workspace_id | uuid |  |  | nullable FK |

#### Constraints
- **PK**: `documentation_updates_pkey (id)`
- **FK**: `documentation_updates_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE`

---

### 2.9 `public.invitations`

```sql
CREATE TABLE IF NOT EXISTS public.invitations ( ... )
```

#### Columns

| Column | Type | NOT NULL | DEFAULT | Notes |
|---|---|:--:|---|---|
| id | uuid | ✅ | gen_random_uuid() | PK |
| email | text | ✅ |  |  |
| workspace_id | uuid | ✅ |  | FK → workspaces(id) |
| role | public.app_role | ✅ | 'user' | ENUM |
| invited_by | uuid | ✅ |  | FK → auth_credentials(id) |
| created_at | timestamptz | ✅ | now() |  |
| expires_at | timestamptz |  | now() + interval '30 days' | nullable |
| used_at | timestamptz |  |  | nullable |

#### Constraints
- **PK**: `invitations_pkey (id)`
- **FK**: `invitations_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE`
- **FK**: `invitations_invited_by_fkey (invited_by) REFERENCES public.auth_credentials(id) ON DELETE RESTRICT`

---

### 2.10 `public.kpi_settings`

```sql
CREATE TABLE IF NOT EXISTS public.kpi_settings ( ... )
```

#### Columns

| Column | Type | NOT NULL | DEFAULT | Notes |
|---|---|:--:|---|---|
| id | uuid | ✅ | gen_random_uuid() | PK |
| hours_multiplier | numeric | ✅ | 1 |  |
| created_at | timestamptz | ✅ | now() |  |
| updated_at | timestamptz | ✅ | now() |  |
| workspace_id | uuid | ✅ |  | UNIQUE, FK |

#### Constraints
- **PK**: `kpi_settings_pkey (id)`
- **UNIQUE**: `workspace_id`
- **FK**: `kpi_settings_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE`

---

### 2.11 `public.profiles`

```sql
CREATE TABLE IF NOT EXISTS public.profiles ( ... )
```

#### Columns

| Column | Type | NOT NULL | DEFAULT | Notes |
|---|---|:--:|---|---|
| id | uuid | ✅ | gen_random_uuid() | PK |
| user_id | uuid | ✅ |  | UNIQUE, FK |
| username | text |  |  | UNIQUE, nullable |
| full_name | text |  |  | nullable |
| created_at | timestamptz | ✅ | now() |  |
| updated_at | timestamptz | ✅ | now() |  |
| salary | numeric |  | 0 | nullable |
| penalty_percentage | numeric |  | 0 | CHECK (0..100), nullable |
| bonus_percentage | numeric |  | 0 | CHECK (0..100), nullable |
| safety_score | numeric |  | 0 | nullable |
| safety_score_last_updated | timestamptz |  | now() | nullable |
| auto_time_enabled | boolean | ✅ | false |  |
| gitlab_username | text |  |  | nullable |

#### Constraints
- **PK**: `profiles_pkey (id)`
- **UNIQUE**: `user_id`
- **UNIQUE**: `username`
- **CHECK**: `penalty_percentage >= 0 AND penalty_percentage <= 100`
- **CHECK**: `bonus_percentage >= 0 AND bonus_percentage <= 100`
- **FK**: `profiles_user_id_fkey (user_id) REFERENCES public.auth_credentials(id) ON DELETE CASCADE`

---

### 2.12 `public.tasks`

```sql
CREATE TABLE IF NOT EXISTS public.tasks ( ... )
```

#### Columns

| Column | Type | NOT NULL | DEFAULT | Notes |
|---|---|:--:|---|---|
| id | uuid | ✅ | gen_random_uuid() | PK |
| title | text | ✅ |  |  |
| description | text |  |  | nullable |
| assigned_to | uuid |  |  | nullable FK |
| assigned_by | uuid | ✅ |  | FK |
| status | text | ✅ | 'pending' | CHECK in pending/in_progress/completed |
| created_at | timestamptz | ✅ | now() |  |
| updated_at | timestamptz | ✅ | now() |  |
| completed_at | timestamptz |  |  | nullable |
| priority | integer | ✅ | 5 | CHECK (0..10) |
| deadline | timestamptz |  |  | nullable |
| canvas_nodes | jsonb |  |  | nullable |
| canvas_edges | jsonb |  |  | nullable |
| estimated_hours | numeric |  |  | nullable |
| github_repo | text |  |  | nullable |
| commit_sha | text |  |  | nullable |
| code_review_passed | boolean |  | false | nullable (DEFAULT задан) |
| last_ai_verification_at | timestamptz |  |  | nullable |
| last_ai_verification_by | uuid |  |  | nullable FK |
| ai_reasoning_summary | jsonb |  |  | nullable |
| ai_verification_context | text |  |  | nullable |
| ai_full_response | jsonb |  |  | nullable |
| verification_history | jsonb |  | '[]'::jsonb | nullable |
| file_finder_criteria | jsonb |  | '[]'::jsonb | nullable |
| branch | text |  |  | nullable |
| workspace_id | uuid |  |  | nullable FK |

#### Constraints
- **PK**: `tasks_pkey (id)`
- **CHECK**: `status = ANY (ARRAY['pending','in_progress','completed'])`
- **CHECK**: `priority >= 0 AND priority <= 10`
- **FK**: `tasks_assigned_to_fkey (assigned_to) REFERENCES public.auth_credentials(id) ON DELETE SET NULL`
- **FK**: `tasks_assigned_by_fkey (assigned_by) REFERENCES public.auth_credentials(id) ON DELETE RESTRICT`
- **FK**: `tasks_last_ai_verification_by_fkey (last_ai_verification_by) REFERENCES public.auth_credentials(id) ON DELETE SET NULL`
- **FK**: `tasks_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE SET NULL`

---

### 2.13 `public.token_usage_logs`

```sql
CREATE TABLE IF NOT EXISTS public.token_usage_logs ( ... )
```

#### Columns

| Column | Type | NOT NULL | DEFAULT | Notes |
|---|---|:--:|---|---|
| id | uuid | ✅ | gen_random_uuid() | PK |
| action_key | text | ✅ |  |  |
| model_name | text | ✅ |  |  |
| prompt_tokens | integer |  | 0 | nullable |
| completion_tokens | integer |  | 0 | nullable |
| total_tokens | integer |  | 0 | nullable |
| created_at | timestamptz | ✅ | now() |  |
| workspace_id | uuid |  |  | nullable FK |

#### Constraints
- **PK**: `token_usage_logs_pkey (id)`
- **FK**: `token_usage_logs_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE SET NULL`

---

### 2.14 `public.user_roles`

```sql
CREATE TABLE IF NOT EXISTS public.user_roles ( ... )
```

#### Columns

| Column | Type | NOT NULL | DEFAULT | Notes |
|---|---|:--:|---|---|
| id | uuid | ✅ | gen_random_uuid() | PK |
| user_id | uuid | ✅ |  | FK |
| role | public.app_role | ✅ | 'user' | ENUM |
| created_at | timestamptz | ✅ | now() |  |
| workspace_id | uuid |  |  | nullable FK |

#### Constraints
- **PK**: `user_roles_pkey (id)`
- **FK**: `user_roles_user_id_fkey (user_id) REFERENCES public.auth_credentials(id) ON DELETE CASCADE`
- **FK**: `user_roles_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE`

---

### 2.15 `public.workspace_members`

```sql
CREATE TABLE IF NOT EXISTS public.workspace_members ( ... )
```

#### Columns

| Column | Type | NOT NULL | DEFAULT | Notes |
|---|---|:--:|---|---|
| id | uuid | ✅ | gen_random_uuid() | PK |
| workspace_id | uuid | ✅ |  | FK |
| user_id | uuid | ✅ |  | FK |
| role | public.app_role | ✅ | 'user' | ENUM |
| created_at | timestamptz | ✅ | now() |  |

#### Constraints
- **PK**: `workspace_members_pkey (id)`
- **FK**: `workspace_members_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE`
- **FK**: `workspace_members_user_id_fkey (user_id) REFERENCES public.auth_credentials(id) ON DELETE CASCADE`
- **UNIQUE**: `workspace_members_user_id_unique (user_id)`
- **UNIQUE**: `workspace_members_workspace_user_unique (workspace_id, user_id)`

> ⚠️ Важно: наличие `UNIQUE(user_id)` означает, что один `user_id` может присутствовать **не более чем в одной** записи `workspace_members` (т.е. по структуре — фактически “один пользователь ↔ максимум один workspace”, независимо от второго UNIQUE).

---

### 2.16 `public.workspace_secrets`

```sql
CREATE TABLE IF NOT EXISTS public.workspace_secrets ( ... )
```

#### Columns

| Column | Type | NOT NULL | DEFAULT | Notes |
|---|---|:--:|---|---|
| id | uuid | ✅ | gen_random_uuid() | PK |
| workspace_id | uuid | ✅ |  | FK |
| secret_key | text | ✅ |  |  |
| secret_value | text | ✅ |  |  |
| created_at | timestamptz | ✅ | now() |  |
| updated_at | timestamptz | ✅ | now() |  |

#### Constraints
- **PK**: `workspace_secrets_pkey (id)`
- **FK**: `workspace_secrets_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE`

---

### 2.17 `public.verification_jobs`

```sql
CREATE TABLE IF NOT EXISTS public.verification_jobs ( ... )
```

#### Columns

| Column | Type | NOT NULL | DEFAULT | Notes |
|---|---|:--:|---|---|
| id | uuid | ✅ | gen_random_uuid() | PK |
| task_id | uuid |  |  | nullable FK |
| repo | text | ✅ |  |  |
| commit_sha | text | ✅ |  |  |
| task_description | text | ✅ |  |  |
| status | text | ✅ | 'pending' |  |
| result | jsonb |  |  | nullable |
| error_message | text |  |  | nullable |
| created_at | timestamptz | ✅ | now() |  |
| updated_at | timestamptz | ✅ | now() |  |
| completed_at | timestamptz |  |  | nullable |

#### Constraints
- **PK**: `verification_jobs_pkey (id)`
- **FK**: `verification_jobs_task_id_fkey (task_id) REFERENCES public.tasks(id) ON DELETE SET NULL`

---

## 3) Embedded migrations (safe & idempotent) — exactly as in script

Этот блок включает **DDL** и **DML** (UPDATE/DELETE/INSERT), выполняемые после создания таблиц.

---

### 3.1 DDL: гарантировать колонку `auth_credentials.is_super_admin`

```sql
ALTER TABLE public.auth_credentials
  ADD COLUMN IF NOT EXISTS is_super_admin boolean NOT NULL DEFAULT false;
```

> Примечание: в `CREATE TABLE auth_credentials` эта колонка уже есть, но миграция “страхует” старые базы.

---

### 3.1 DML: проставить `is_super_admin = true` из `user_roles` со старой ролью `super_admin`

```sql
UPDATE public.auth_credentials ac
SET is_super_admin = true
WHERE ac.id IN (
  SELECT ur.user_id
  FROM public.user_roles ur
  WHERE ur.role::text = 'super_admin'
);
```

---

### 3.1 DML: нормализация ролей (старые значения → новые)

#### user_roles
```sql
UPDATE public.user_roles
SET role = 'admin'
WHERE role::text IN ('super_admin','workspace_admin');

UPDATE public.user_roles
SET role = 'user'
WHERE role::text IN ('workspace_user');
```

#### workspace_members
```sql
UPDATE public.workspace_members
SET role = 'admin'
WHERE role::text IN ('super_admin','workspace_admin');

UPDATE public.workspace_members
SET role = 'user'
WHERE role::text IN ('workspace_user');
```

#### invitations
```sql
UPDATE public.invitations
SET role = 'admin'
WHERE role::text IN ('super_admin','workspace_admin');

UPDATE public.invitations
SET role = 'user'
WHERE role::text IN ('workspace_user');
```

---

### 3.1 DML: дедупликация `documentation_embeddings` по `(file_path, workspace_id)` по свежести

```sql
WITH ranked_embeddings AS (
  SELECT
    id,
    row_number() OVER (
      PARTITION BY file_path, workspace_id
      ORDER BY updated_at DESC, created_at DESC, id DESC
    ) AS rn
  FROM public.documentation_embeddings
)
DELETE FROM public.documentation_embeddings de
USING ranked_embeddings re
WHERE de.id = re.id
  AND re.rn > 1;
```

---

### 3.1 DDL: добавить UNIQUE на `(file_path, workspace_id)` для `documentation_embeddings` (условно)

Если constraint не существует, добавляется:

```sql
ALTER TABLE public.documentation_embeddings
  ADD CONSTRAINT documentation_embeddings_file_path_workspace_key
  UNIQUE (file_path, workspace_id);
```

---

### 3.1 DML: переименование `action_key` в `ai_model_settings` (mapping)

```sql
UPDATE public.ai_model_settings
SET action_key = CASE action_key
  WHEN 'task_verification' THEN 'code_verification'
  WHEN 'task_estimation' THEN 'task_hours_estimation'
  WHEN 'commit_hours' THEN 'commit_hours_estimation'
  WHEN 'documentation_update' THEN 'documentation_generation'
  WHEN 'documentation_index' THEN 'documentation_embeddings'
  WHEN 'tasks_knowledge' THEN 'tasks_knowledge_chat'
  ELSE action_key
END
WHERE action_key IN (
  'task_verification',
  'task_estimation',
  'commit_hours',
  'documentation_update',
  'documentation_index',
  'tasks_knowledge'
);
```

---

### 3.2 ✅ New addition: `continue_verification` defaults per workspace (INSERT … SELECT)

Добавляет запись в `ai_model_settings` для каждого workspace, если отсутствует:

```sql
INSERT INTO public.ai_model_settings (action_key, action_name, model_name, api_provider, workspace_id)
SELECT 'continue_verification', 'Продолжение верификации кода', 'gpt-5.1-codex-max', 'openai', w.id
FROM public.workspaces w
WHERE NOT EXISTS (
  SELECT 1
  FROM public.ai_model_settings s
  WHERE s.workspace_id = w.id
    AND s.action_key = 'continue_verification'
);
```

---

### 3.2 DDL: UNIQUE `(date, workspace_id)` на `daily_summaries` (условно)

Если constraint не существует, добавляется:

```sql
ALTER TABLE public.daily_summaries
  ADD CONSTRAINT daily_summaries_date_workspace_key UNIQUE (date, workspace_id);
```

---

## 4) Indexes (DDL)

Создаются индексы (все `CREATE INDEX IF NOT EXISTS …`):

```sql
CREATE INDEX IF NOT EXISTS idx_ai_model_settings_workspace_id ON public.ai_model_settings(workspace_id);
CREATE INDEX IF NOT EXISTS idx_daily_summaries_workspace_id ON public.daily_summaries(workspace_id);
CREATE INDEX IF NOT EXISTS idx_doc_embeddings_workspace_id ON public.documentation_embeddings(workspace_id);
CREATE INDEX IF NOT EXISTS idx_doc_queue_workspace_id ON public.documentation_queue(workspace_id);
CREATE INDEX IF NOT EXISTS idx_doc_updates_workspace_id ON public.documentation_updates(workspace_id);
CREATE INDEX IF NOT EXISTS idx_invitations_workspace_id ON public.invitations(workspace_id);
CREATE INDEX IF NOT EXISTS idx_tasks_workspace_id ON public.tasks(workspace_id);
CREATE INDEX IF NOT EXISTS idx_tasks_assigned_to ON public.tasks(assigned_to);
CREATE INDEX IF NOT EXISTS idx_tasks_assigned_by ON public.tasks(assigned_by);
CREATE INDEX IF NOT EXISTS idx_user_roles_user_id ON public.user_roles(user_id);
CREATE INDEX IF NOT EXISTS idx_workspace_secrets_workspace_id ON public.workspace_secrets(workspace_id);
```

---

## 5) Dependency map (as implied by FK constraints)

- `auth_credentials` (root table)
- `workspaces` → `auth_credentials(id)` via `created_by`

### Tables referencing `workspaces`
- `ai_model_settings` (ON DELETE SET NULL)
- `ai_writer_settings` (ON DELETE CASCADE)
- `daily_summaries` (ON DELETE CASCADE)
- `documentation_embeddings` (ON DELETE CASCADE)
- `documentation_queue` (ON DELETE CASCADE)
- `documentation_updates` (ON DELETE CASCADE)
- `invitations` (ON DELETE CASCADE)
- `kpi_settings` (ON DELETE CASCADE)
- `tasks` (ON DELETE SET NULL)
- `token_usage_logs` (ON DELETE SET NULL)
- `user_roles` (ON DELETE CASCADE)
- `workspace_members` (ON DELETE CASCADE)
- `workspace_secrets` (ON DELETE CASCADE)

### Tables referencing `auth_credentials`
- `profiles.user_id` (ON DELETE CASCADE)
- `tasks.assigned_to` (ON DELETE SET NULL)
- `tasks.assigned_by` (ON DELETE RESTRICT)
- `tasks.last_ai_verification_by` (ON DELETE SET NULL)
- `invitations.invited_by` (ON DELETE RESTRICT)
- `user_roles.user_id` (ON DELETE CASCADE)
- `workspace_members.user_id` (ON DELETE CASCADE)

### Other
- `verification_jobs.task_id` → `tasks(id)` (ON DELETE SET NULL)

---

## 6) In-script behaviors that are not “pure structure”

В скрипте есть DML, влияющий на данные:
- выставление `auth_credentials.is_super_admin` по старой роли `super_admin`
- нормализация ролей (старые значения → `admin/user`) в `user_roles`, `workspace_members`, `invitations`
- дедупликация `documentation_embeddings` по `(file_path, workspace_id)` с сохранением самой свежей записи
- переименование `action_key` в `ai_model_settings` по mapping
- вставка дефолтных `ai_model_settings` для `continue_verification` на каждый workspace (если отсутствует)
