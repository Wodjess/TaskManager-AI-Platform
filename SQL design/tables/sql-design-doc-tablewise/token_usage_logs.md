# token_usage_logs

**Schema:** `public`  
**Source of truth:** provided SQL migration script (`BEGIN; … COMMIT;`)  
**Scope:** This document describes **only** what exists in the script: tables, columns, constraints, indexes, and the embedded migrations that touch this object.


## Purpose
Stores token usage accounting per AI action and model.
Workspace reference is nullable and detaches on workspace deletion (`SET NULL`) to preserve usage history.

## Columns
| Column | Type | NOT NULL | Default | Notes |
|---|---|:--:|---|---|
| `id` | `uuid` | ✅ | gen_random_uuid() | Primary key |
| `action_key` | `text` | ✅ |  | Aligns with ai_model_settings.action_key |
| `model_name` | `text` | ✅ |  |  |
| `prompt_tokens` | `integer` |  | 0 | nullable |
| `completion_tokens` | `integer` |  | 0 | nullable |
| `total_tokens` | `integer` |  | 0 | nullable |
| `created_at` | `timestamptz` | ✅ | now() |  |
| `workspace_id` | `uuid` |  |  | nullable; FK → workspaces(id) ON DELETE SET NULL |

## Constraints

### Primary key
- `token_usage_logs_pkey` (`id`)


## Foreign keys
- `token_usage_logs_workspace_id_fkey`: (`workspace_id`) → `public.workspaces(id)` ON DELETE SET NULL


## Embedded migrations touching this table
(No additional embedded migrations touch this table.)


## Typical access patterns / example queries
```sql
-- Aggregate token usage by action for a workspace
SELECT action_key, sum(total_tokens) AS total
FROM public.token_usage_logs
WHERE workspace_id = $1
GROUP BY action_key
ORDER BY total DESC;

-- Recent logs
SELECT *
FROM public.token_usage_logs
WHERE workspace_id = $1
ORDER BY created_at DESC
LIMIT 100;
```
