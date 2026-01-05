# kpi_settings

**Schema:** `public`  
**Source of truth:** provided SQL migration script (`BEGIN; … COMMIT;`)  
**Scope:** This document describes **only** what exists in the script: tables, columns, constraints, indexes, and the embedded migrations that touch this object.


## Purpose
Workspace-scoped numeric tuning settings for KPI calculations.
One row per workspace is enforced by `workspace_id UNIQUE`.

## Columns
| Column | Type | NOT NULL | Default | Notes |
|---|---|:--:|---|---|
| `id` | `uuid` | ✅ | gen_random_uuid() | Primary key |
| `hours_multiplier` | `numeric` | ✅ | 1 |  |
| `created_at` | `timestamptz` | ✅ | now() |  |
| `updated_at` | `timestamptz` | ✅ | now() |  |
| `workspace_id` | `uuid` | ✅ |  | UNIQUE; FK → workspaces(id) ON DELETE CASCADE |

## Constraints

### Primary key
- `kpi_settings_pkey` (`id`)


### Unique
- `workspace_id`


## Foreign keys
- `kpi_settings_workspace_id_fkey`: (`workspace_id`) → `public.workspaces(id)` ON DELETE CASCADE


## Embedded migrations touching this table
(No additional embedded migrations touch this table.)


## Typical access patterns / example queries
```sql
-- Fetch KPI multiplier for workspace (1 row max)
SELECT hours_multiplier
FROM public.kpi_settings
WHERE workspace_id = $1;
```
