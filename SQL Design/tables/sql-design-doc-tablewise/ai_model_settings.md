# ai_model_settings

**Schema:** `public`  
**Source of truth:** provided SQL migration script (`BEGIN; … COMMIT;`)  
**Scope:** This document describes **only** what exists in the script: tables, columns, constraints, indexes, and the embedded migrations that touch this object.


## Purpose
Stores per-action AI model configuration: which model/provider/endpoint to use for a given `action_key`.
Supports optional workspace scoping via `workspace_id` (nullable). If a workspace is deleted, configs remain but are detached (`SET NULL`).

## Columns
| Column | Type | NOT NULL | Default | Notes |
|---|---|:--:|---|---|
| `id` | `uuid` | ✅ | gen_random_uuid() | Primary key |
| `action_key` | `text` | ✅ |  | Logical action identifier (remapped by migration) |
| `action_name` | `text` | ✅ |  | Human-readable name |
| `model_name` | `text` | ✅ |  |  |
| `api_endpoint` | `text` | ✅ | 'https://api.openai.com/v1/chat/completions' |  |
| `created_at` | `timestamptz` | ✅ | now() |  |
| `updated_at` | `timestamptz` | ✅ | now() |  |
| `api_provider` | `text` | ✅ | 'openai' |  |
| `workspace_id` | `uuid` |  |  | nullable; FK → workspaces(id) ON DELETE SET NULL |

## Constraints

### Primary key
- `ai_model_settings_pkey` (`id`)


## Foreign keys
- `ai_model_settings_workspace_id_fkey`: (`workspace_id`) → `public.workspaces(id)` ON DELETE SET NULL


## Indexes
- `idx_ai_model_settings_workspace_id` on (`workspace_id`)


## Embedded migrations touching this table
- DML remaps legacy `action_key` values:
  - `task_verification` → `code_verification`
  - `task_estimation` → `task_hours_estimation`
  - `commit_hours` → `commit_hours_estimation`
  - `documentation_update` → `documentation_generation`
  - `documentation_index` → `documentation_embeddings`
  - `tasks_knowledge` → `tasks_knowledge_chat`
- DML inserts per-workspace default row for:
  - `action_key = 'continue_verification'`
  - `action_name = 'Продолжение верификации кода'`
  - `model_name = 'gpt-5.1-codex-max'`
  - `api_provider = 'openai'`


## Typical access patterns / example queries
```sql
-- Get model config for an action in a workspace
SELECT *
FROM public.ai_model_settings
WHERE workspace_id = $1 AND action_key = $2
ORDER BY updated_at DESC;

-- Fallback config (workspace_id is NULL) pattern (if you use it in app logic)
SELECT *
FROM public.ai_model_settings
WHERE (workspace_id = $1 OR workspace_id IS NULL) AND action_key = $2
ORDER BY (workspace_id IS NULL), updated_at DESC;
```
