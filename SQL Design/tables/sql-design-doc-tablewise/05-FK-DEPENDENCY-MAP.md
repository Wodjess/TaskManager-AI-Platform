# 05 — FK Dependency Map (from the script)

## Root tables
- `auth_credentials` (no FK dependencies)
- `workspaces` depends on `auth_credentials` via `created_by`

## Workspace-scoped tables
These reference `workspaces(id)`:
- `ai_model_settings.workspace_id` → `workspaces(id)` **ON DELETE SET NULL**
- `ai_writer_settings.workspace_id` → `workspaces(id)` **ON DELETE CASCADE**
- `daily_summaries.workspace_id` → `workspaces(id)` **ON DELETE CASCADE**
- `documentation_embeddings.workspace_id` → `workspaces(id)` **ON DELETE CASCADE**
- `documentation_queue.workspace_id` → `workspaces(id)` **ON DELETE CASCADE**
- `documentation_updates.workspace_id` → `workspaces(id)` **ON DELETE CASCADE**
- `invitations.workspace_id` → `workspaces(id)` **ON DELETE CASCADE**
- `kpi_settings.workspace_id` → `workspaces(id)` **ON DELETE CASCADE**
- `tasks.workspace_id` → `workspaces(id)` **ON DELETE SET NULL**
- `token_usage_logs.workspace_id` → `workspaces(id)` **ON DELETE SET NULL**
- `user_roles.workspace_id` → `workspaces(id)` **ON DELETE CASCADE**
- `workspace_members.workspace_id` → `workspaces(id)` **ON DELETE CASCADE**
- `workspace_secrets.workspace_id` → `workspaces(id)` **ON DELETE CASCADE**

## Auth-scoped references
These reference `auth_credentials(id)`:
- `workspaces.created_by` **RESTRICT**
- `profiles.user_id` **CASCADE**
- `tasks.assigned_to` **SET NULL**
- `tasks.assigned_by` **RESTRICT**
- `tasks.last_ai_verification_by` **SET NULL**
- `invitations.invited_by` **RESTRICT**
- `user_roles.user_id` **CASCADE**
- `workspace_members.user_id` **CASCADE**

## Cross-domain references
- `verification_jobs.task_id` → `tasks(id)` **ON DELETE SET NULL**
