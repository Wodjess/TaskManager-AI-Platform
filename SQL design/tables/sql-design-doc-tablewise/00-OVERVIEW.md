# 00 — Overview: How the database works (from the script)

This database models:
1) **Authentication identities** (`auth_credentials`)  
2) **Workspaces** as the tenant boundary (`workspaces`) and workspace-scoped config/data  
3) **Membership & roles** (`workspace_members`, `user_roles`, `invitations`, plus optional `profiles`)  
4) **Task management + AI verification** (`tasks`, `verification_jobs`)  
5) **AI configuration & token accounting** (`ai_model_settings`, `token_usage_logs`)  
6) **Documentation ingestion & embeddings** (`documentation_queue`, `documentation_updates`, `documentation_embeddings`)  
7) **Workspace configuration/secrets/KPI tuning** (`workspace_secrets`, `kpi_settings`)  
8) **Daily summaries** (`daily_summaries`) and writer settings (`ai_writer_settings`)

---

## Tenancy model (workspace-scoped data)
Most domain tables include `workspace_id` and are tied to `workspaces(id)` with one of these delete behaviors:

- **CASCADE**: deleting a workspace deletes its scoped data  
  (`ai_writer_settings`, `daily_summaries`, `documentation_*`, `invitations`, `kpi_settings`, `user_roles`, `workspace_members`, `workspace_secrets`)
- **SET NULL**: deleting a workspace keeps historical records but detaches them  
  (`ai_model_settings`, `tasks`, `token_usage_logs`)

This is the core multi-tenant boundary the schema encodes.

---

## Identity + membership + authorization
- `auth_credentials` stores login identity and an **extra boolean super-admin flag** (`is_super_admin`).
- `workspaces.created_by` points to an identity.
- `workspace_members` ties identities to a workspace + role (enum `app_role`).
  - Note: the script contains both `UNIQUE(user_id)` and `UNIQUE(workspace_id, user_id)`, which structurally enforces **a user can belong to at most one workspace**.
- `user_roles` also stores role per user (optionally workspace-scoped).
  - The embedded migrations normalize older role strings into `admin`/`user`.

Invitations:
- `invitations` allow inviting an email into a workspace with a role and expiry window.

Profiles:
- `profiles` provides optional HR-like fields (salary, penalty/bonus %, safety score) per user identity.

---

## Tasks + AI verification
- `tasks` is the central work item with optional assignment (`assigned_to`) and mandatory `assigned_by`.
- Verification-related fields are embedded directly in `tasks` (AI reasoning summary, verification history, etc.).
- `verification_jobs` stores an externalized verification run entity referencing a task optionally (`task_id` nullable, SET NULL on task deletion).

---

## Documentation ingestion pipeline (queue → updates → embeddings)
- `documentation_queue` stores queued jobs for repo/branch/files (status tracking).
- `documentation_updates` stores run-level aggregation (counts and status).
- `documentation_embeddings` stores the final ingested content + vector embedding.
  - Embedded migrations ensure there is a UNIQUE constraint on `(file_path, workspace_id)` and a cleanup step keeps only the latest row per `(file_path, workspace_id)`.

---

## AI configuration model
- `ai_model_settings` configures which model/provider/endpoint is used for a given `action_key`.
  - Embedded migration remaps older `action_key` values to new names.
  - Another migration inserts a default `continue_verification` action per workspace if missing.
- `ai_writer_settings` configures whether periodic writing is enabled and the days period.
- `token_usage_logs` stores model token usage per action.

---

## “What to read first”
If you’re new:
1) `auth_credentials.md`
2) `workspaces.md`
3) `workspace_members.md` + `user_roles.md` + `invitations.md`
4) `tasks.md` + `verification_jobs.md`
5) `documentation_queue.md` → `documentation_updates.md` → `documentation_embeddings.md`
6) `ai_model_settings.md` + `token_usage_logs.md`
