# profiles

**Schema:** `public`  
**Source of truth:** provided SQL migration script (`BEGIN; … COMMIT;`)  
**Scope:** This document describes **only** what exists in the script: tables, columns, constraints, indexes, and the embedded migrations that touch this object.


## Purpose
Optional profile enrichment for an identity (`user_id`):
- HR-ish fields: `salary`, `penalty_percentage`, `bonus_percentage`
- safety tracking: `safety_score`, `safety_score_last_updated`
- integrations: `gitlab_username`

## Columns
| Column | Type | NOT NULL | Default | Notes |
|---|---|:--:|---|---|
| `id` | `uuid` | ✅ | gen_random_uuid() | Primary key |
| `user_id` | `uuid` | ✅ |  | UNIQUE; FK → auth_credentials(id) ON DELETE CASCADE |
| `username` | `text` |  |  | UNIQUE; nullable |
| `full_name` | `text` |  |  | nullable |
| `created_at` | `timestamptz` | ✅ | now() |  |
| `updated_at` | `timestamptz` | ✅ | now() |  |
| `salary` | `numeric` |  | 0 | nullable |
| `penalty_percentage` | `numeric` |  | 0 | CHECK 0..100; nullable |
| `bonus_percentage` | `numeric` |  | 0 | CHECK 0..100; nullable |
| `safety_score` | `numeric` |  | 0 | nullable |
| `safety_score_last_updated` | `timestamptz` |  | now() | nullable |
| `auto_time_enabled` | `boolean` | ✅ | false |  |
| `gitlab_username` | `text` |  |  | nullable |

## Constraints

### Primary key
- `profiles_pkey` (`id`)


### Unique
- `user_id`
- `username`


### Check
- `penalty_percentage >= 0 AND penalty_percentage <= 100`
- `bonus_percentage >= 0 AND bonus_percentage <= 100`


## Foreign keys
- `profiles_user_id_fkey`: (`user_id`) → `public.auth_credentials(id)` ON DELETE CASCADE


## Embedded migrations touching this table
(No additional embedded migrations touch this table.)


## Typical access patterns / example queries
```sql
-- Get profile by identity
SELECT *
FROM public.profiles
WHERE user_id = $1;

-- Enforce one profile per user by schema (UNIQUE user_id)
```
