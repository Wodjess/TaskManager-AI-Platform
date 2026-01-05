# 06 — Troubleshooting (schema-grounded)

## Problem: `type "vector" does not exist` or `extension "vector" is not available`
**Cause:** `documentation_embeddings.embedding` uses `vector(1536)` and the script attempts `CREATE EXTENSION IF NOT EXISTS vector;`.  
**Fix:** install/enable pgvector (or comment out the extension + table column usage in environments where embeddings are not needed).

## Problem: UNIQUE violation on `workspaces.name` or `auth_credentials.email`
**Cause:** these columns are declared UNIQUE in table definitions.  
**Fix:** choose unique values; query for existing rows before insert.

## Problem: Cannot delete a user (auth_credentials) due to FK constraint
**Cause:** these references use `ON DELETE RESTRICT`:
- `workspaces.created_by`
- `invitations.invited_by`
- `tasks.assigned_by`

**Fix:** reassign or delete the dependent rows first (application decision), then retry delete.

## Problem: User cannot join a second workspace
**Cause:** `workspace_members` contains `UNIQUE(user_id)` → one workspace per user.  
**Fix:** if multi-workspace membership is intended, this constraint must be removed/changed in a migration (not part of current script).

## Problem: Legacy role strings cause errors / unexpected behavior
**Cause:** older databases may have role strings like `super_admin`, `workspace_admin`, `workspace_user`.
The embedded migrations convert them to `admin/user`.

**Fix:** rerun the migration script or run the normalization UPDATE statements from `/source/schema.sql`.

## Problem: Duplicate documentation embeddings prevented by UNIQUE
**Cause:** After embedded migration, `UNIQUE(file_path, workspace_id)` is added.  
**Fix:** upsert by `(file_path, workspace_id)` or delete/replace old row before insert (application choice).

## Problem: Missing `continue_verification` action config
**Cause:** migration inserts it per workspace; if a workspace was created after running the script, it won’t be auto-inserted unless the script runs again or app creates it.
**Fix:** insert row for that workspace or rerun the insert statement from script.

Next: `07-MIGRATIONS-NOTES.md`.
