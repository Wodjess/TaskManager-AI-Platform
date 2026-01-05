# 07) Embedded migrations — 3.1 (safe & idempotent)

Раздел соответствует секции скрипта:

```sql
-- 3.1) Embedded migrations (safe & idempotent)
```

Ниже — SQL строго как в скрипте, с кратким описанием эффекта.

---

## 07.1 DDL: добавить колонку `auth_credentials.is_super_admin` (если нет)

```sql
ALTER TABLE public.auth_credentials
  ADD COLUMN IF NOT EXISTS is_super_admin boolean NOT NULL DEFAULT false;
```

---

## 07.2 DML: установить `is_super_admin = true` для пользователей со старой ролью `super_admin`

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

## 07.3 DML: нормализация ролей в `user_roles`

```sql
UPDATE public.user_roles
SET role = 'admin'
WHERE role::text IN ('super_admin','workspace_admin');

UPDATE public.user_roles
SET role = 'user'
WHERE role::text IN ('workspace_user');
```

---

## 07.4 DML: нормализация ролей в `workspace_members`

```sql
UPDATE public.workspace_members
SET role = 'admin'
WHERE role::text IN ('super_admin','workspace_admin');

UPDATE public.workspace_members
SET role = 'user'
WHERE role::text IN ('workspace_user');
```

---

## 07.5 DML: нормализация ролей в `invitations`

```sql
UPDATE public.invitations
SET role = 'admin'
WHERE role::text IN ('super_admin','workspace_admin');

UPDATE public.invitations
SET role = 'user'
WHERE role::text IN ('workspace_user');
```

---

## 07.6 DML: дедупликация `documentation_embeddings` по `(file_path, workspace_id)` (оставить самую свежую)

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

## 07.7 DDL: добавить UNIQUE на `(file_path, workspace_id)` (если отсутствует)

```sql
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class r ON r.oid = c.conrelid
    JOIN pg_namespace ns ON ns.oid = r.relnamespace
    WHERE ns.nspname = 'public'
      AND r.relname = 'documentation_embeddings'
      AND c.contype = 'u'
      AND pg_get_constraintdef(c.oid) LIKE 'UNIQUE (file_path, workspace_id)%'
  ) THEN
    ALTER TABLE public.documentation_embeddings
      ADD CONSTRAINT documentation_embeddings_file_path_workspace_key
      UNIQUE (file_path, workspace_id);
  END IF;
END $$;
```

---

## 07.8 DML: переименование `action_key` в `ai_model_settings` по mapping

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
