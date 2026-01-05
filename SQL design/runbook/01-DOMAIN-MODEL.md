# 01 — Domain model (tables grouped by responsibility)

## A) Identity & authentication
### `auth_credentials`
Stores identities. Primary key is UUID; email is unique; has `is_active` and `is_super_admin`.

### `profiles`
Optional extension for a user identity (1:1 via `profiles.user_id UNIQUE`), includes salary and scoring fields.

## B) Tenancy boundary
### `workspaces`
Represents a tenant. Created by an identity (`created_by` → `auth_credentials.id`, `RESTRICT`).

## C) Membership, roles, invites
### `workspace_members`
Links a user to a workspace with a role (`app_role`).  
**Important structural effect:** `UNIQUE(user_id)` forces a user to belong to at most one workspace.

### `user_roles`
Stores role assignment for a user (optionally with workspace_id). Embedded migrations normalize legacy role strings.

### `invitations`
Invites an email to join a workspace with a role, expiring by default in 30 days. Embedded migrations normalize legacy role strings.

## D) Tasks & verification
### `tasks`
Core task record with status, assignment, priority, and embedded AI verification fields.

### `verification_jobs`
Tracks verification runs; may reference a task (nullable), and is preserved if a task is deleted (FK sets NULL).

## E) AI configuration & accounting
### `ai_model_settings`
Defines which model/provider/endpoint to use for a given `action_key` (remapped in embedded migration). Also inserts per-workspace defaults for `continue_verification`.

### `ai_writer_settings`
Workspace-scoped periodic writer settings; one row per workspace (`workspace_id UNIQUE`).

### `token_usage_logs`
Accounting logs for tokens per action/model.

## F) Documentation ingestion pipeline
### `documentation_queue`
Per-file queue items with status and timestamps.

### `documentation_updates`
Run-level aggregation (counts/status/details).

### `documentation_embeddings`
Final indexed content + embedding vector. Embedded migration deduplicates and adds unique constraint `(file_path, workspace_id)`.

## G) Workspace configuration
### `kpi_settings`
One row per workspace; numeric tuning.

### `workspace_secrets`
Secrets key/value store, workspace-scoped (no uniqueness on key in script).

Next: `02-INVARIANTS-AND-CONSTRAINTS.md`.
