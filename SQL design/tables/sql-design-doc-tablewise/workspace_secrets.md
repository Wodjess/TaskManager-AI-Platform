# workspace_secrets

**Schema:** `public`  
**Source of truth:** provided SQL migration script (`BEGIN; … COMMIT;`)  
**Scope:** This document describes **only** what exists in the script: tables, columns, constraints, indexes, and the embedded migrations that touch this object.


## Purpose
Workspace-scoped key/value secrets store.
The script defines no uniqueness on `secret_key`, so uniqueness (if desired) must be enforced by application logic or future migrations.

## Columns
| Column | Type | NOT NULL | Default | Notes |
|---|---|:--:|---|---|
| `id` | `uuid` | ✅ | gen_random_uuid() | Primary key |
| `workspace_id` | `uuid` | ✅ |  | FK → workspaces(id) ON DELETE CASCADE |
| `secret_key` | `text` | ✅ |  |  |
| `secret_value` | `text` | ✅ |  |  |
| `created_at` | `timestamptz` | ✅ | now() |  |
| `updated_at` | `timestamptz` | ✅ | now() |  |

## Constraints

### Primary key
- `workspace_secrets_pkey` (`id`)


## Foreign keys
- `workspace_secrets_workspace_id_fkey`: (`workspace_id`) → `public.workspaces(id)` ON DELETE CASCADE


## Indexes
- `idx_workspace_secrets_workspace_id` on (`workspace_id`)


## Embedded migrations touching this table
(No additional embedded migrations touch this table.)


## Typical access patterns / example queries
```sql
-- Get secret by key for a workspace
SELECT secret_value
FROM public.workspace_secrets
WHERE workspace_id = $1 AND secret_key = $2
ORDER BY updated_at DESC;
```
