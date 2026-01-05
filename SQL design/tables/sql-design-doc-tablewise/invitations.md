# invitations

**Schema:** `public`  
**Source of truth:** provided SQL migration script (`BEGIN; … COMMIT;`)  
**Scope:** This document describes **only** what exists in the script: tables, columns, constraints, indexes, and the embedded migrations that touch this object.


## Purpose
Invitation mechanism to bring a user (by email) into a workspace with a given role, expiring after 30 days by default.
The inviter identity is protected by `ON DELETE RESTRICT` (cannot delete inviter while invitation references it).

## Columns
| Column | Type | NOT NULL | Default | Notes |
|---|---|:--:|---|---|
| `id` | `uuid` | ✅ | gen_random_uuid() | Primary key |
| `email` | `text` | ✅ |  | Invitee email |
| `workspace_id` | `uuid` | ✅ |  | FK → workspaces(id) ON DELETE CASCADE |
| `role` | `public.app_role` | ✅ | 'user' | Enum: user/admin |
| `invited_by` | `uuid` | ✅ |  | FK → auth_credentials(id) ON DELETE RESTRICT |
| `created_at` | `timestamptz` | ✅ | now() |  |
| `expires_at` | `timestamptz` |  | now() + interval '30 days' | nullable |
| `used_at` | `timestamptz` |  |  | nullable |

## Constraints

### Primary key
- `invitations_pkey` (`id`)


## Foreign keys
- `invitations_workspace_id_fkey`: (`workspace_id`) → `public.workspaces(id)` ON DELETE CASCADE
- `invitations_invited_by_fkey`: (`invited_by`) → `public.auth_credentials(id)` ON DELETE RESTRICT


## Indexes
- `idx_invitations_workspace_id` on (`workspace_id`)


## Embedded migrations touching this table
- DML normalizes legacy role strings into enum values (`admin`/`user`) by updating `role::text`.


## Typical access patterns / example queries
```sql
-- Find active invitation by email+workspace
SELECT *
FROM public.invitations
WHERE workspace_id = $1 AND email = $2 AND used_at IS NULL AND expires_at > now()
ORDER BY created_at DESC;
```
