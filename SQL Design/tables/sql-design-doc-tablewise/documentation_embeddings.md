# documentation_embeddings

**Schema:** `public`  
**Source of truth:** provided SQL migration script (`BEGIN; … COMMIT;`)  
**Scope:** This document describes **only** what exists in the script: tables, columns, constraints, indexes, and the embedded migrations that touch this object.


## Purpose
Stores final, queryable documentation chunks with an embedding vector.

Key details from embedded migrations:
- Before adding UNIQUE, the script deletes duplicates per `(file_path, workspace_id)` keeping the most recent.
- Then it adds `UNIQUE(file_path, workspace_id)` (if missing).

## Columns
| Column | Type | NOT NULL | Default | Notes |
|---|---|:--:|---|---|
| `id` | `uuid` | ✅ | gen_random_uuid() | Primary key |
| `file_path` | `text` | ✅ |  |  |
| `file_sha` | `text` | ✅ |  |  |
| `content` | `text` | ✅ |  | Raw extracted content |
| `embedding` | `vector(1536)` | ✅ |  | Requires extension `vector` |
| `created_at` | `timestamptz` | ✅ | now() |  |
| `updated_at` | `timestamptz` | ✅ | now() |  |
| `workspace_id` | `uuid` |  |  | nullable; FK → workspaces(id) ON DELETE CASCADE |

## Constraints

### Primary key
- `documentation_embeddings_pkey` (`id`)


### Unique
- (Added in migration) `documentation_embeddings_file_path_workspace_key` (`file_path`, `workspace_id`)


## Foreign keys
- `documentation_embeddings_workspace_id_fkey`: (`workspace_id`) → `public.workspaces(id)` ON DELETE CASCADE


## Indexes
- `idx_doc_embeddings_workspace_id` on (`workspace_id`)


## Embedded migrations touching this table
- DML: deduplicate per `(file_path, workspace_id)` by newest `updated_at/created_at/id`.
- DDL: add `UNIQUE(file_path, workspace_id)` if missing with name:
  - `documentation_embeddings_file_path_workspace_key`


## Typical access patterns / example queries
```sql
-- Fetch embedding row for a specific path in a workspace
SELECT *
FROM public.documentation_embeddings
WHERE workspace_id = $1 AND file_path = $2;

-- List all indexed files (paths) for a workspace
SELECT file_path, file_sha, updated_at
FROM public.documentation_embeddings
WHERE workspace_id = $1
ORDER BY updated_at DESC;
```
