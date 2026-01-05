# 08 — Quick reference (single-page index)

## Tables (17)
- auth_credentials
- workspaces
- ai_model_settings
- ai_writer_settings
- daily_summaries
- documentation_embeddings
- documentation_queue
- documentation_updates
- invitations
- kpi_settings
- profiles
- tasks
- token_usage_logs
- user_roles
- workspace_members
- workspace_secrets
- verification_jobs

## Unique constraints of interest
- auth_credentials: UNIQUE(email)
- workspaces: UNIQUE(name)
- ai_writer_settings: UNIQUE(workspace_id)
- kpi_settings: UNIQUE(workspace_id)
- profiles: UNIQUE(user_id), UNIQUE(username)
- workspace_members: UNIQUE(user_id), UNIQUE(workspace_id, user_id)
- daily_summaries: UNIQUE(date, workspace_id) (added in embedded migration)
- documentation_embeddings: UNIQUE(file_path, workspace_id) (added in embedded migration)

## Status fields (CHECK vs free-form)
- CHECK enforced:
  - tasks.status in {pending,in_progress,completed}
- Free-form text (no CHECK in script):
  - documentation_queue.status
  - documentation_updates.status
  - verification_jobs.status

## Indexes created by script
See `../design-sections/09-indexes.md` or `../tables/sql-design-doc-tablewise/04-INDEXES.md` (depending on extracted structure).  
Also in this package: `runbook/05-INTEGRITY-QUERIES.md` has an index existence query.
