# workspace_members

**Schema:** `public`  
**Source of truth:** provided SQL migration script (`BEGIN; … COMMIT;`)  
**Scope:** This document describes **only** what exists in the script: tables, columns, constraints, indexes, and the embedded migrations that touch this object.


## Purpose
Membership table linking identities to a workspace with a role.
**Structural note from constraints:** the script includes `UNIQUE(user_id)` which enforces that a given user can appear in at most one membership row, i.e. belongs to at most one workspace.

## Columns
| Column | Type | NOT NULL | Default | Notes |
|---|---|:--:|---|---|
| `id` | `uuid` | ✅ | gen_random_uuid() | Primary key |
| `workspace_id` | `uuid` | ✅ |  | FK → workspaces(id) ON DELETE CASCADE |
| `user_id` | `uuid` | ✅ |  | FK → auth_credentials(id) ON DELETE CASCADE |
| `role` | `public.app_role` | ✅ | 'user' | Enum: user/admin |
| `created_at` | `timestamptz` | ✅ | now() |  |

## Constraints

### Primary key
- `workspace_members_pkey` (`id`)


### Unique
- `workspace_members_user_id_unique` (`user_id`)
- `workspace_members_workspace_user_unique` (`workspace_id`, `user_id`)


## Foreign keys
- `workspace_members_workspace_id_fkey`: (`workspace_id`) → `public.workspaces(id)` ON DELETE CASCADE
- `workspace_members_user_id_fkey`: (`user_id`) → `public.auth_credentials(id)` ON DELETE CASCADE


## Embedded migrations touching this table
- DML normalizes legacy `role::text` values to current enum values (`admin`/`user`).


## Typical access patterns / example queries
```sql
-- Membership for a user (at most one row because of UNIQUE(user_id))
SELECT *
FROM public.workspace_members
WHERE user_id = $1;

-- Members in a workspace
SELECT *
FROM public.workspace_members
WHERE workspace_id = $1
ORDER BY created_at ASC;
```
