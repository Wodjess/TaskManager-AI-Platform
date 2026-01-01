# Table-wise Design Docs (1 file = 1 table)

This package is meant to be “zero-questions” for a reader: each table has its own `.md` with **purpose, exact DDL details (columns/constraints/indexes), relationships**, and **how the table participates in the system flows**.

## How to navigate
- Start with: `00-OVERVIEW.md`
- For auth & workspaces: `auth_credentials.md`, `workspaces.md`, `workspace_members.md`, `user_roles.md`, `profiles.md`, `invitations.md`
- For work items: `tasks.md`, `verification_jobs.md`, `token_usage_logs.md`
- For AI + documentation pipeline: `ai_model_settings.md`, `ai_writer_settings.md`, `daily_summaries.md`, `documentation_queue.md`, `documentation_updates.md`, `documentation_embeddings.md`
- For secrets/config: `workspace_secrets.md`, `kpi_settings.md`

## Files in this folder
- `00-OVERVIEW.md` — system model and flows (auth, workspaces, tasks, documentation, verification)
- `01-EXTENSIONS.md` — `pgcrypto`, `vector`
- `02-TYPE-app_role.md` — enum `public.app_role`
- `03-EMBEDDED-MIGRATIONS.md` — all DDL/DML executed after table creation
- `04-INDEXES.md` — index list from the script
- `05-FK-DEPENDENCY-MAP.md` — dependency graph extracted from FK definitions
- `*.md` — one per table (exactly 17 tables)
