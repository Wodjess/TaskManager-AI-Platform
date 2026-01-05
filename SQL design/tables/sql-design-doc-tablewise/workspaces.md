# workspaces

**Schema:** `public`  
**Source of truth:** provided SQL migration script (`BEGIN; … COMMIT;`)  
**Scope:** This document describes **only** what exists in the script: tables, columns, constraints, indexes, and the embedded migrations that touch this object.


## Purpose
Represents the main tenancy boundary (“workspace”). Many tables include `workspace_id` to scope data/config to a workspace.

`created_by` ties the workspace to an identity and uses `ON DELETE RESTRICT` (you cannot delete the creator row while a workspace references it).

## Columns
| Column | Type | NOT NULL | Default | Notes |
|---|---|:--:|---|---|
| `id` | `uuid` | ✅ | gen_random_uuid() | Primary key |
| `name` | `text` | ✅ |  | UNIQUE |
| `description` | `text` |  |  | nullable |
| `created_by` | `uuid` | ✅ |  | FK → auth_credentials(id) |
| `created_at` | `timestamptz` | ✅ | now() |  |
| `updated_at` | `timestamptz` | ✅ | now() |  |
| `is_active` | `boolean` | ✅ | true |  |

## Constraints

### Primary key
- `workspaces_pkey` (`id`)


### Unique
- `name`


## Foreign keys
- `workspaces_created_by_fkey`: (`created_by`) → `public.auth_credentials(id)` ON DELETE RESTRICT


## Embedded migrations touching this table
- Embedded migration 3.2 inserts default `ai_model_settings` rows per workspace for `continue_verification` (if missing).


## Typical access patterns / example queries
```sql
-- Find workspace by name (unique)
SELECT * FROM public.workspaces WHERE name = $1;

-- List active workspaces
SELECT id, name FROM public.workspaces WHERE is_active = true ORDER BY created_at DESC;
```
