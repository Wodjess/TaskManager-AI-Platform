# 04 — Indexes (exact list from script)

The script creates the following indexes (all `IF NOT EXISTS`):

- `idx_ai_model_settings_workspace_id` on `public.ai_model_settings(workspace_id)`
- `idx_daily_summaries_workspace_id` on `public.daily_summaries(workspace_id)`
- `idx_doc_embeddings_workspace_id` on `public.documentation_embeddings(workspace_id)`
- `idx_doc_queue_workspace_id` on `public.documentation_queue(workspace_id)`
- `idx_doc_updates_workspace_id` on `public.documentation_updates(workspace_id)`
- `idx_invitations_workspace_id` on `public.invitations(workspace_id)`
- `idx_tasks_workspace_id` on `public.tasks(workspace_id)`
- `idx_tasks_assigned_to` on `public.tasks(assigned_to)`
- `idx_tasks_assigned_by` on `public.tasks(assigned_by)`
- `idx_user_roles_user_id` on `public.user_roles(user_id)`
- `idx_workspace_secrets_workspace_id` on `public.workspace_secrets(workspace_id)`
