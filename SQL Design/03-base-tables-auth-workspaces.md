# 03) Base tables (auth + workspaces)

Раздел соответствует секции скрипта:

```sql
-- 2) Base tables (auth + workspaces)
```

---

## 03.1 `public.auth_credentials`

### DDL (как в скрипте)

```sql
CREATE TABLE IF NOT EXISTS public.auth_credentials (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,

  -- ✅ Встроено
  is_super_admin boolean NOT NULL DEFAULT false,

  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT auth_credentials_pkey PRIMARY KEY (id)
);
```

### Columns

| Column | Type | NOT NULL | DEFAULT | Inline constraints |
|---|---|:--:|---|---|
| id | uuid | ✅ | gen_random_uuid() |  |
| email | text | ✅ |  | UNIQUE |
| password_hash | text | ✅ |  |  |
| is_active | boolean | ✅ | true |  |
| is_super_admin | boolean | ✅ | false |  |
| created_at | timestamptz | ✅ | now() |  |

### Constraints
- PK: `auth_credentials_pkey (id)`
- UNIQUE (inline): `email`

---

## 03.2 `public.workspaces`

### DDL (как в скрипте)

```sql
CREATE TABLE IF NOT EXISTS public.workspaces (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  description text,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  is_active boolean NOT NULL DEFAULT true,
  CONSTRAINT workspaces_pkey PRIMARY KEY (id),
  CONSTRAINT workspaces_created_by_fkey
    FOREIGN KEY (created_by) REFERENCES public.auth_credentials(id)
    ON DELETE RESTRICT
);
```

### Columns

| Column | Type | NOT NULL | DEFAULT | Inline constraints |
|---|---|:--:|---|---|
| id | uuid | ✅ | gen_random_uuid() |  |
| name | text | ✅ |  | UNIQUE |
| description | text |  |  |  |
| created_by | uuid | ✅ |  | FK |
| created_at | timestamptz | ✅ | now() |  |
| updated_at | timestamptz | ✅ | now() |  |
| is_active | boolean | ✅ | true |  |

### Constraints
- PK: `workspaces_pkey (id)`
- UNIQUE (inline): `name`
- FK: `workspaces_created_by_fkey (created_by) REFERENCES public.auth_credentials(id) ON DELETE RESTRICT`
