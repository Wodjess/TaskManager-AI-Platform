# 03 — Embedded migrations (post-DDL changes) — exact script behavior

This script includes a “safe & idempotent” embedded migrations block that runs **after** table creation.

---

## 3.1 Schema safety: `auth_credentials.is_super_admin`

```sql
ALTER TABLE public.auth_credentials
  ADD COLUMN IF NOT EXISTS is_super_admin boolean NOT NULL DEFAULT false;
```

Even though `is_super_admin` already exists in the `CREATE TABLE` in this script, this `ALTER` line ensures older DBs still gain the column.

---

## 3.1 Data migrations: roles normalization & super admin flag

### Set `auth_credentials.is_super_admin = true` for users previously tagged as `super_admin` in `user_roles`
```sql
UPDATE public.auth_credentials ac
SET is_super_admin = true
WHERE ac.id IN (
  SELECT ur.user_id
  FROM public.user_roles ur
  WHERE ur.role::text = 'super_admin'
);
```

### Normalize legacy role strings → current enum values (`admin`, `user`)

For `user_roles`:
```sql
UPDATE public.user_roles
SET role = 'admin'
WHERE role::text IN ('super_admin','workspace_admin');

UPDATE public.user_roles
SET role = 'user'
WHERE role::text IN ('workspace_user');
```

For `workspace_members`:
```sql
UPDATE public.workspace_members
SET role = 'admin'
WHERE role::text IN ('super_admin','workspace_admin');

UPDATE public.workspace_members
SET role = 'user'
WHERE role::text IN ('workspace_user');
```

For `invitations`:
```sql
UPDATE public.invitations
SET role = 'admin'
WHERE role::text IN ('super_admin','workspace_admin');

UPDATE public.invitations
SET role = 'user'
WHERE role::text IN ('workspace_user');
```

---

## 3.1 Data cleanup: deduplicate embeddings to prepare for UNIQUE constraint

Keeps only the latest row per `(file_path, workspace_id)` according to:
`updated_at DESC, created_at DESC, id DESC`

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

## 3.1 Schema change: add UNIQUE `(file_path, workspace_id)` if missing

```sql
ALTER TABLE public.documentation_embeddings
  ADD CONSTRAINT documentation_embeddings_file_path_workspace_key
  UNIQUE (file_path, workspace_id);
```

---

## 3.1 Data migration: rename `ai_model_settings.action_key` values

The script remaps older keys into newer naming:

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

## 3.2 New addition: default model for `continue_verification` per workspace

Inserts a row for each workspace if missing:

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

## 3.2 Schema change: add UNIQUE `(date, workspace_id)` on `daily_summaries` if missing

```sql
ALTER TABLE public.daily_summaries
  ADD CONSTRAINT daily_summaries_date_workspace_key UNIQUE (date, workspace_id);
```
