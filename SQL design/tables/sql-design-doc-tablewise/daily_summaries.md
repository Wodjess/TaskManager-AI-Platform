# daily_summaries

**Schema:** `public`  
**Source of truth:** provided SQL migration script (`BEGIN; … COMMIT;`)  
**Scope:** This document describes **only** what exists in the script: tables, columns, constraints, indexes, and the embedded migrations that touch this object.


## Purpose
Stores daily aggregated summary data (JSON) per date and (optionally) workspace.

The embedded migration adds a unique constraint on `(date, workspace_id)` so that each workspace has at most one summary per date.

## Columns
| Column | Type | NOT NULL | Default | Notes |
|---|---|:--:|---|---|
| `id` | `uuid` | ✅ | gen_random_uuid() | Primary key |
| `date` | `date` | ✅ |  |  |
| `summary_data` | `jsonb` | ✅ |  |  |
| `created_at` | `timestamptz` |  | now() | nullable |
| `updated_at` | `timestamptz` |  | now() | nullable |
| `workspace_id` | `uuid` |  |  | nullable; FK → workspaces(id) ON DELETE CASCADE |

## Constraints

### Primary key
- `daily_summaries_pkey` (`id`)


### Unique
- (Added in migration) `daily_summaries_date_workspace_key` (`date`, `workspace_id`)


## Foreign keys
- `daily_summaries_workspace_id_fkey`: (`workspace_id`) → `public.workspaces(id)` ON DELETE CASCADE


## Indexes
- `idx_daily_summaries_workspace_id` on (`workspace_id`)


## Embedded migrations touching this table
- DDL adds `UNIQUE (date, workspace_id)` if missing:
  - constraint name: `daily_summaries_date_workspace_key`


## Typical access patterns / example queries
```sql
-- Fetch summary for a date in a workspace
SELECT *
FROM public.daily_summaries
WHERE workspace_id = $1 AND date = $2;

-- Latest summaries
SELECT *
FROM public.daily_summaries
WHERE workspace_id = $1
ORDER BY date DESC
LIMIT 30;
```
