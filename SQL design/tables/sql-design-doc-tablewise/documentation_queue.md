# documentation_queue

**Schema:** `public`  
**Source of truth:** provided SQL migration script (`BEGIN; … COMMIT;`)  
**Scope:** This document describes **only** what exists in the script: tables, columns, constraints, indexes, and the embedded migrations that touch this object.


## Purpose
Queue table for documentation ingestion jobs. Tracks file/repo/branch and execution timestamps.
`status` is `text` with default `'pending'` (no CHECK constraint in the script).

## Columns
| Column | Type | NOT NULL | Default | Notes |
|---|---|:--:|---|---|
| `id` | `uuid` | ✅ | gen_random_uuid() | Primary key |
| `job_id` | `uuid` | ✅ |  | Job correlation id |
| `file_path` | `text` | ✅ |  |  |
| `file_content` | `text` |  |  | nullable; optional payload |
| `repo_name` | `text` | ✅ |  |  |
| `branch_name` | `text` | ✅ |  |  |
| `commit_sha` | `text` |  |  | nullable |
| `status` | `text` | ✅ | 'pending' | Free-form string in this script |
| `error_message` | `text` |  |  | nullable |
| `created_at` | `timestamptz` | ✅ | now() |  |
| `started_at` | `timestamptz` |  |  | nullable |
| `completed_at` | `timestamptz` |  |  | nullable |
| `workspace_id` | `uuid` |  |  | nullable; FK → workspaces(id) ON DELETE CASCADE |

## Constraints

### Primary key
- `documentation_queue_pkey` (`id`)


## Foreign keys
- `documentation_queue_workspace_id_fkey`: (`workspace_id`) → `public.workspaces(id)` ON DELETE CASCADE


## Indexes
- `idx_doc_queue_workspace_id` on (`workspace_id`)


## Embedded migrations touching this table
(No additional embedded migrations touch this table.)


## Typical access patterns / example queries
```sql
-- Fetch pending jobs for a workspace
SELECT *
FROM public.documentation_queue
WHERE workspace_id = $1 AND status = 'pending'
ORDER BY created_at ASC;

-- Mark job started/completed is application logic (not defined in script).
```
