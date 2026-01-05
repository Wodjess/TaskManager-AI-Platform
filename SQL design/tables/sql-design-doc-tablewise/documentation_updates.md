# documentation_updates

**Schema:** `public`  
**Source of truth:** provided SQL migration script (`BEGIN; … COMMIT;`)  
**Scope:** This document describes **only** what exists in the script: tables, columns, constraints, indexes, and the embedded migrations that touch this object.


## Purpose
Stores run-level tracking for documentation update processes:
- counters (`files_processed`, `files_success`, `files_error`, `total_files`)
- progress pointer (`current_file`)
- status + details JSON

No CHECK constraints on `status` exist in the script.

## Columns
| Column | Type | NOT NULL | Default | Notes |
|---|---|:--:|---|---|
| `id` | `uuid` | ✅ | gen_random_uuid() | Primary key |
| `run_date` | `timestamptz` | ✅ | now() |  |
| `files_processed` | `integer` | ✅ | 0 |  |
| `files_success` | `integer` | ✅ | 0 |  |
| `files_error` | `integer` | ✅ | 0 |  |
| `details` | `jsonb` |  |  | nullable |
| `created_at` | `timestamptz` | ✅ | now() |  |
| `status` | `text` |  | 'pending' | nullable |
| `total_files` | `integer` |  | 0 | nullable |
| `current_file` | `text` |  |  | nullable |
| `workspace_id` | `uuid` |  |  | nullable; FK → workspaces(id) ON DELETE CASCADE |

## Constraints

### Primary key
- `documentation_updates_pkey` (`id`)


## Foreign keys
- `documentation_updates_workspace_id_fkey`: (`workspace_id`) → `public.workspaces(id)` ON DELETE CASCADE


## Indexes
- `idx_doc_updates_workspace_id` on (`workspace_id`)


## Embedded migrations touching this table
(No additional embedded migrations touch this table.)


## Typical access patterns / example queries
```sql
-- Latest runs
SELECT *
FROM public.documentation_updates
WHERE workspace_id = $1
ORDER BY run_date DESC
LIMIT 20;
```
