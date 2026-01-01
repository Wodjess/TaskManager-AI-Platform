# ai_writer_settings

**Schema:** `public`  
**Source of truth:** provided SQL migration script (`BEGIN; … COMMIT;`)  
**Scope:** This document describes **only** what exists in the script: tables, columns, constraints, indexes, and the embedded migrations that touch this object.


## Purpose
Workspace-scoped settings for an “AI writer” periodic process.
- Exactly one row per workspace is enforced by `workspace_id UNIQUE`.
- Deleting a workspace deletes this settings row (`CASCADE`).

## Columns
| Column | Type | NOT NULL | Default | Notes |
|---|---|:--:|---|---|
| `id` | `uuid` | ✅ | gen_random_uuid() | Primary key |
| `days_period` | `integer` | ✅ | 7 | CHECK: must be 1, 3, or 7 |
| `enabled` | `boolean` | ✅ | true |  |
| `created_at` | `timestamptz` |  | now() | nullable |
| `updated_at` | `timestamptz` |  | now() | nullable |
| `workspace_id` | `uuid` |  |  | UNIQUE; FK → workspaces(id) ON DELETE CASCADE |

## Constraints

### Primary key
- `ai_writer_settings_pkey` (`id`)


### Unique
- `workspace_id`


### Check
- `days_period = ANY (ARRAY[1,3,7])`


## Foreign keys
- `ai_writer_settings_workspace_id_fkey`: (`workspace_id`) → `public.workspaces(id)` ON DELETE CASCADE


## Embedded migrations touching this table
(No additional embedded migrations touch this table.)


## Typical access patterns / example queries
```sql
-- Fetch writer settings for a workspace (1 row max)
SELECT *
FROM public.ai_writer_settings
WHERE workspace_id = $1;
```
