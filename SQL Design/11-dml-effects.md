# 11) DML effects (exact DML statements present in script)

Этот раздел перечисляет **только DML**, который встречается в предоставленном скрипте (UPDATE/DELETE/INSERT).  
Цель: быстро понять, какие операции над данными заложены внутри миграции.

---

## 11.1 UPDATE: выставить `auth_credentials.is_super_admin = true` по старой роли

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

## 11.2 UPDATE: нормализация ролей в `user_roles`

```sql
UPDATE public.user_roles
SET role = 'admin'
WHERE role::text IN ('super_admin','workspace_admin');

UPDATE public.user_roles
SET role = 'user'
WHERE role::text IN ('workspace_user');
```

---

## 11.3 UPDATE: нормализация ролей в `workspace_members`

```sql
UPDATE public.workspace_members
SET role = 'admin'
WHERE role::text IN ('super_admin','workspace_admin');

UPDATE public.workspace_members
SET role = 'user'
WHERE role::text IN ('workspace_user');
```

---

## 11.4 UPDATE: нормализация ролей в `invitations`

```sql
UPDATE public.invitations
SET role = 'admin'
WHERE role::text IN ('super_admin','workspace_admin');

UPDATE public.invitations
SET role = 'user'
WHERE role::text IN ('workspace_user');
```

---

## 11.5 DELETE: дедупликация `documentation_embeddings` (оставить 1 запись на (file_path, workspace_id))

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

## 11.6 UPDATE: переименование `action_key` в `ai_model_settings`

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

## 11.7 INSERT: добавить `continue_verification` в `ai_model_settings` для каждого workspace (если нет)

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
