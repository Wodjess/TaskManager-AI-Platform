# 03 — Delete behavior matrix (FK ON DELETE)

This matrix is derived from FK definitions in the script.

## A) Deletes of `auth_credentials(id)`
**Restricted (deletion blocked if referenced):**
- `workspaces.created_by` → RESTRICT
- `invitations.invited_by` → RESTRICT
- `tasks.assigned_by` → RESTRICT

**Cascades (deleting identity deletes dependent rows):**
- `profiles.user_id` → CASCADE
- `user_roles.user_id` → CASCADE
- `workspace_members.user_id` → CASCADE

**Set null (identity deletion detaches reference):**
- `tasks.assigned_to` → SET NULL
- `tasks.last_ai_verification_by` → SET NULL

## B) Deletes of `workspaces(id)`
**Cascade (deleting workspace deletes rows):**
- `ai_writer_settings.workspace_id`
- `daily_summaries.workspace_id`
- `documentation_embeddings.workspace_id`
- `documentation_queue.workspace_id`
- `documentation_updates.workspace_id`
- `invitations.workspace_id`
- `kpi_settings.workspace_id`
- `user_roles.workspace_id`
- `workspace_members.workspace_id`
- `workspace_secrets.workspace_id`

**Set null (workspace deletion detaches reference):**
- `ai_model_settings.workspace_id`
- `tasks.workspace_id`
- `token_usage_logs.workspace_id`

## C) Deletes of `tasks(id)`
**Set null (task deletion preserves job history):**
- `verification_jobs.task_id` → SET NULL

Next: `04-FLOWS-END-TO-END.md`.
