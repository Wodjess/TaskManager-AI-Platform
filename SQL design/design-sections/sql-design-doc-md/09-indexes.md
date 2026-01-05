# 09) Indexes

Раздел соответствует секции скрипта:

```sql
-- 4) Indexes
```

Все индексы создаются через `CREATE INDEX IF NOT EXISTS ...`.

---

## 09.1 Index list (как в скрипте)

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

## 09.2 Table → indexes mapping (derived from statements above)

- `public.ai_model_settings`: `idx_ai_model_settings_workspace_id (workspace_id)`
- `public.daily_summaries`: `idx_daily_summaries_workspace_id (workspace_id)`
- `public.documentation_embeddings`: `idx_doc_embeddings_workspace_id (workspace_id)`
- `public.documentation_queue`: `idx_doc_queue_workspace_id (workspace_id)`
- `public.documentation_updates`: `idx_doc_updates_workspace_id (workspace_id)`
- `public.invitations`: `idx_invitations_workspace_id (workspace_id)`
- `public.tasks`: `idx_tasks_workspace_id (workspace_id)`, `idx_tasks_assigned_to (assigned_to)`, `idx_tasks_assigned_by (assigned_by)`
- `public.user_roles`: `idx_user_roles_user_id (user_id)`
- `public.workspace_secrets`: `idx_workspace_secrets_workspace_id (workspace_id)`
