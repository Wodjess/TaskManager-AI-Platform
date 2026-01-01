# auth_credentials

**Schema:** `public`  
**Source of truth:** provided SQL migration script (`BEGIN; … COMMIT;`)  
**Scope:** This document describes **only** what exists in the script: tables, columns, constraints, indexes, and the embedded migrations that touch this object.


## Purpose
Stores authentication identities. This is the **root identity table** referenced by most other auth-related objects.

Important semantics from the script:
- `email` is unique.
- `is_super_admin` exists both in `CREATE TABLE` and is additionally guarded by an `ALTER TABLE … ADD COLUMN IF NOT EXISTS` for older DBs.

## Columns
| Column | Type | NOT NULL | Default | Notes |
|---|---|:--:|---|---|
| `id` | `uuid` | ✅ | gen_random_uuid() | Primary key |
| `email` | `text` | ✅ |  | UNIQUE |
| `password_hash` | `text` | ✅ |  |  |
| `is_active` | `boolean` | ✅ | true |  |
| `is_super_admin` | `boolean` | ✅ | false | Also reinforced by ALTER TABLE IF NOT EXISTS |
| `created_at` | `timestamptz` | ✅ | now() |  |

## Constraints

### Primary key
- `auth_credentials_pkey` (`id`)


### Unique
- `email`


## Embedded migrations touching this table
- DDL safety: `ALTER TABLE … ADD COLUMN IF NOT EXISTS is_super_admin …`
- DML: sets `is_super_admin = true` for users whose legacy `user_roles.role::text = 'super_admin'`


## Typical access patterns / example queries
```sql
-- Lookup by email (enforced unique)
SELECT * FROM public.auth_credentials WHERE email = $1;

-- Active users
SELECT id, email FROM public.auth_credentials WHERE is_active = true;

-- Super admins
SELECT id, email FROM public.auth_credentials WHERE is_super_admin = true;
```
