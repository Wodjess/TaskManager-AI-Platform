# user_roles

**Schema:** `public`  
**Source of truth:** provided SQL migration script (`BEGIN; … COMMIT;`)  
**Scope:** This document describes **only** what exists in the script: tables, columns, constraints, indexes, and the embedded migrations that touch this object.


## Purpose
Stores role assignment for an identity, optionally scoped by workspace via `workspace_id` (nullable).
The embedded migrations normalize legacy role strings into enum values.

## Columns
| Column | Type | NOT NULL | Default | Notes |
|---|---|:--:|---|---|
| `id` | `uuid` | ✅ | gen_random_uuid() | Primary key |
| `user_id` | `uuid` | ✅ |  | FK → auth_credentials(id) ON DELETE CASCADE |
| `role` | `public.app_role` | ✅ | 'user' | Enum: user/admin |
| `created_at` | `timestamptz` | ✅ | now() |  |
| `workspace_id` | `uuid` |  |  | nullable; FK → workspaces(id) ON DELETE CASCADE |

## Constraints

### Primary key
- `user_roles_pkey` (`id`)


## Foreign keys
- `user_roles_user_id_fkey`: (`user_id`) → `public.auth_credentials(id)` ON DELETE CASCADE
- `user_roles_workspace_id_fkey`: (`workspace_id`) → `public.workspaces(id)` ON DELETE CASCADE


## Indexes
- `idx_user_roles_user_id` on (`user_id`)


## Embedded migrations touching this table
- DML normalizes legacy `role::text` values to current enum values:
  - `'super_admin'` / `'workspace_admin'` → `'admin'`
  - `'workspace_user'` → `'user'`
- DML also uses legacy `'super_admin'` to set `auth_credentials.is_super_admin = true`.


## Typical access patterns / example queries
```sql
-- Roles for a user (workspace-scoped and/or global)
SELECT *
FROM public.user_roles
WHERE user_id = $1
ORDER BY created_at DESC;
```
