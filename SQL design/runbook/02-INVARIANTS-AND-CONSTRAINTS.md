# 02 — Invariants & constraints (what the DB enforces)

This section lists invariants that are **actually enforced** by constraints in `/source/schema.sql`.

## 1) Global identity invariants
- `auth_credentials.email` is unique.
- `profiles.user_id` is unique (one profile per identity).

## 2) Workspace invariants
- `workspaces.name` is unique.
- `workspaces.created_by` must exist in `auth_credentials` (FK).
- Deleting the creator row is blocked while referenced (`ON DELETE RESTRICT`).

## 3) Membership invariants
- `workspace_members.user_id UNIQUE`:
  - A user can appear in at most one membership row → structurally: a user belongs to **at most one** workspace.
- `workspace_members (workspace_id, user_id)` is also unique:
  - Prevents duplicate membership rows for same pair (redundant given UNIQUE(user_id), but present).

## 4) Roles invariants
- Role values come from enum `public.app_role`: only `user` or `admin`.
- Embedded migrations **convert** legacy string roles into `admin`/`user` by updating `role::text` in:
  - `user_roles`, `workspace_members`, `invitations`.

## 5) Task invariants
- `tasks.status` is CHECK-limited to `pending`, `in_progress`, `completed`.
- `tasks.priority` is CHECK-limited to range `0..10`.
- `tasks.assigned_by` must exist (FK, RESTRICT on delete).
- If `assigned_to` is deleted, task remains with `assigned_to = NULL`.

## 6) Daily summaries invariants
- Embedded migration adds `UNIQUE(date, workspace_id)` to `daily_summaries` (if missing).

## 7) Documentation embeddings invariants
- Embedded migration adds `UNIQUE(file_path, workspace_id)` to `documentation_embeddings` (if missing).
- Before adding UNIQUE, script deletes duplicates keeping latest by `updated_at/created_at/id`.

## 8) One-row-per-workspace invariants
- `ai_writer_settings.workspace_id UNIQUE`
- `kpi_settings.workspace_id UNIQUE`

## Not enforced by the script (important to know)
These may be intended but are *not enforced*:
- No uniqueness for `workspace_secrets(secret_key, workspace_id)`.
- No CHECK constraints for many “status” columns:
  - `documentation_queue.status` is free-form text with default `'pending'`.
  - `documentation_updates.status` is free-form text (nullable with default `'pending'`).
  - `verification_jobs.status` is free-form text with default `'pending'`.

Next: `03-DELETE-BEHAVIOR.md`.
