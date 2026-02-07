# tasks

**Schema:** `public`  
**Source of truth:** provided SQL migration script (`BEGIN; … COMMIT;`)  
**Scope:** This document describes **only** what exists in the script: tables, columns, constraints, indexes, and the embedded migrations that touch this object.


## Purpose
Central work item table.
- Assignment: optional `assigned_to`, mandatory `assigned_by`.
- Status model: `pending` → `in_progress` → `completed` (enforced by CHECK only for allowed values, not transitions).
- Contains fields to store AI verification metadata and history inside the task row.

## Columns
| Column | Type | NOT NULL | Default | Notes |
|---|---|:--:|---|---|
| `id` | `uuid` | ✅ | gen_random_uuid() | Primary key |
| `title` | `text` | ✅ |  |  |
| `description` | `text` |  |  | nullable |
| `assigned_to` | `uuid` |  |  | nullable; FK → auth_credentials(id) ON DELETE SET NULL |
| `assigned_by` | `uuid` | ✅ |  | FK → auth_credentials(id) ON DELETE RESTRICT |
| `status` | `text` | ✅ | 'pending' | CHECK pending/in_progress/completed |
| `created_at` | `timestamptz` | ✅ | now() |  |
| `updated_at` | `timestamptz` | ✅ | now() |  |
| `completed_at` | `timestamptz` |  |  | nullable |
| `priority` | `integer` | ✅ | 5 | CHECK 0..10 |
| `deadline` | `timestamptz` |  |  | nullable |
| `canvas_nodes` | `jsonb` |  |  | nullable |
| `canvas_edges` | `jsonb` |  |  | nullable |
| `estimated_hours` | `numeric` |  |  | nullable |
| `github_repo` | `text` |  |  | nullable |
| `commit_sha` | `text` |  |  | nullable |
| `code_review_passed` | `boolean` |  | false | nullable |
| `last_ai_verification_at` | `timestamptz` |  |  | nullable |
| `last_ai_verification_by` | `uuid` |  |  | nullable; FK → auth_credentials(id) ON DELETE SET NULL |
| `ai_reasoning_summary` | `jsonb` |  |  | nullable |
| `ai_verification_context` | `text` |  |  | nullable |
| `ai_full_response` | `jsonb` |  |  | nullable |
| `verification_history` | `jsonb` |  | '[]'::jsonb | nullable |
| `file_finder_criteria` | `jsonb` |  | '[]'::jsonb | nullable |
| `branch` | `text` |  |  | nullable |
| `workspace_id` | `uuid` |  |  | nullable; FK → workspaces(id) ON DELETE SET NULL |

## Constraints

### Primary key
- `tasks_pkey` (`id`)


### Check
- `status = ANY (ARRAY['pending','in_progress','completed'])`
- `priority >= 0 AND priority <= 10`


## Foreign keys
- `tasks_assigned_to_fkey`: (`assigned_to`) → `public.auth_credentials(id)` ON DELETE SET NULL
- `tasks_assigned_by_fkey`: (`assigned_by`) → `public.auth_credentials(id)` ON DELETE RESTRICT
- `tasks_last_ai_verification_by_fkey`: (`last_ai_verification_by`) → `public.auth_credentials(id)` ON DELETE SET NULL
- `tasks_workspace_id_fkey`: (`workspace_id`) → `public.workspaces(id)` ON DELETE SET NULL


## Indexes
- `idx_tasks_workspace_id` on (`workspace_id`)
- `idx_tasks_assigned_to` on (`assigned_to`)
- `idx_tasks_assigned_by` on (`assigned_by`)


## Embedded migrations touching this table
(No additional embedded migrations touch this table.)


## Typical access patterns / example queries
```sql
-- List tasks by assignee
SELECT *
FROM public.tasks
WHERE assigned_to = $1
ORDER BY updated_at DESC;

-- Tasks in a workspace
SELECT *
FROM public.tasks
WHERE workspace_id = $1
ORDER BY created_at DESC;

-- Status breakdown
SELECT status, count(*)
FROM public.tasks
WHERE workspace_id = $1
GROUP BY status;
```
