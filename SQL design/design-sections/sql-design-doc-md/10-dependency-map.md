# 10) Dependency map (derived from FK constraints in script)

Этот раздел **не добавляет новых фактов** — он просто группирует зависимости, которые прямо указаны в `FOREIGN KEY ... REFERENCES ... ON DELETE ...` внутри DDL скрипта.

---

## 10.1 Root / base tables

- `public.auth_credentials` — корневая таблица (на неё ссылаются другие)
- `public.workspaces` — зависит от `auth_credentials(id)` через `created_by`

---

## 10.2 Tables depending on `auth_credentials`

- `public.workspaces.created_by` → `auth_credentials(id)` **ON DELETE RESTRICT**
- `public.profiles.user_id` → `auth_credentials(id)` **ON DELETE CASCADE**
- `public.tasks.assigned_to` → `auth_credentials(id)` **ON DELETE SET NULL**
- `public.tasks.assigned_by` → `auth_credentials(id)` **ON DELETE RESTRICT**
- `public.tasks.last_ai_verification_by` → `auth_credentials(id)` **ON DELETE SET NULL**
- `public.invitations.invited_by` → `auth_credentials(id)` **ON DELETE RESTRICT**
- `public.user_roles.user_id` → `auth_credentials(id)` **ON DELETE CASCADE**
- `public.workspace_members.user_id` → `auth_credentials(id)` **ON DELETE CASCADE**

---

## 10.3 Tables depending on `workspaces`

- `public.ai_model_settings.workspace_id` → `workspaces(id)` **ON DELETE SET NULL**
- `public.ai_writer_settings.workspace_id` → `workspaces(id)` **ON DELETE CASCADE**
- `public.daily_summaries.workspace_id` → `workspaces(id)` **ON DELETE CASCADE**
- `public.documentation_embeddings.workspace_id` → `workspaces(id)` **ON DELETE CASCADE**
- `public.documentation_queue.workspace_id` → `workspaces(id)` **ON DELETE CASCADE**
- `public.documentation_updates.workspace_id` → `workspaces(id)` **ON DELETE CASCADE**
- `public.invitations.workspace_id` → `workspaces(id)` **ON DELETE CASCADE**
- `public.kpi_settings.workspace_id` → `workspaces(id)` **ON DELETE CASCADE**
- `public.tasks.workspace_id` → `workspaces(id)` **ON DELETE SET NULL**
- `public.token_usage_logs.workspace_id` → `workspaces(id)` **ON DELETE SET NULL**
- `public.user_roles.workspace_id` → `workspaces(id)` **ON DELETE CASCADE**
- `public.workspace_members.workspace_id` → `workspaces(id)` **ON DELETE CASCADE**
- `public.workspace_secrets.workspace_id` → `workspaces(id)` **ON DELETE CASCADE**

---

## 10.4 Verification chain

- `public.verification_jobs.task_id` → `public.tasks(id)` **ON DELETE SET NULL**
