# 07 — Migration notes (why embedded migrations exist)

This script is designed to be safely re-run (`IF NOT EXISTS` and conditional DO blocks).

## A) Schema drift protection
- `auth_credentials.is_super_admin` is added via `ALTER TABLE … IF NOT EXISTS`, even though it exists in the `CREATE TABLE` here.
  - This protects older installations where the column didn’t exist.

## B) Backward compatibility for roles
- The system’s role model is now an enum with values `user/admin`.
- The embedded migrations rewrite old string role names to current enum values.

## C) Making embeddings unique safely
- Before adding `UNIQUE(file_path, workspace_id)`:
  - the script deletes duplicates keeping only the most recent row (by `updated_at/created_at/id`).
- This prevents the UNIQUE constraint addition from failing.

## D) Action key naming evolution
- `ai_model_settings.action_key` values are remapped from old names to new names.
- This implies the application code likely expects the new names.

## E) Default model config bootstrapping
- The script inserts a default `continue_verification` entry for each workspace if it is missing.
- This is a convenience bootstrap to avoid “missing config” errors.
