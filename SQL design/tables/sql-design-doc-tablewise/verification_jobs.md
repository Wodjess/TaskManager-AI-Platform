# verification_jobs

**Schema:** `public`  
**Source of truth:** provided SQL migration script (`BEGIN; … COMMIT;`)  
**Scope:** This document describes **only** what exists in the script: tables, columns, constraints, indexes, and the embedded migrations that touch this object.


## Purpose
Stores code verification job runs, optionally linked to a `tasks` row.
`task_id` is nullable and is set to NULL if the task is deleted.

## Columns
| Column | Type | NOT NULL | Default | Notes |
|---|---|:--:|---|---|
| `id` | `uuid` | ✅ | gen_random_uuid() | Primary key |
| `task_id` | `uuid` |  |  | nullable; FK → tasks(id) ON DELETE SET NULL |
| `repo` | `text` | ✅ |  |  |
| `commit_sha` | `text` | ✅ |  |  |
| `task_description` | `text` | ✅ |  |  |
| `status` | `text` | ✅ | 'pending' | Free-form string in this script |
| `result` | `jsonb` |  |  | nullable |
| `error_message` | `text` |  |  | nullable |
| `created_at` | `timestamptz` | ✅ | now() |  |
| `updated_at` | `timestamptz` | ✅ | now() |  |
| `completed_at` | `timestamptz` |  |  | nullable |

## Constraints

### Primary key
- `verification_jobs_pkey` (`id`)


## Foreign keys
- `verification_jobs_task_id_fkey`: (`task_id`) → `public.tasks(id)` ON DELETE SET NULL


## Embedded migrations touching this table
(No additional embedded migrations touch this table.)


## Typical access patterns / example queries
```sql
-- Jobs for a task
SELECT *
FROM public.verification_jobs
WHERE task_id = $1
ORDER BY created_at DESC;

-- Pending jobs
SELECT *
FROM public.verification_jobs
WHERE status = 'pending'
ORDER BY created_at ASC;
```
