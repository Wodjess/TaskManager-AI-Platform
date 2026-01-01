# 05) Users, Roles, Invitations, KPI, Secrets

Таблицы этого раздела:
- `invitations`
- `profiles`
- `user_roles`
- `workspace_members`
- `workspace_secrets`
- `kpi_settings`

---

## 05.1 `public.invitations`

### DDL

```sql
CREATE TABLE IF NOT EXISTS public.invitations (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  email text NOT NULL,
  workspace_id uuid NOT NULL,
  role public.app_role NOT NULL DEFAULT 'user',
  invited_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz DEFAULT (now() + interval '30 days'),
  used_at timestamptz,
  CONSTRAINT invitations_pkey PRIMARY KEY (id),
  CONSTRAINT invitations_workspace_id_fkey
    FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id)
    ON DELETE CASCADE,
  CONSTRAINT invitations_invited_by_fkey
    FOREIGN KEY (invited_by) REFERENCES public.auth_credentials(id)
    ON DELETE RESTRICT
);
```

### Columns

| Column | Type | NOT NULL | DEFAULT |
|---|---|:--:|---|
| id | uuid | ✅ | gen_random_uuid() |
| email | text | ✅ |  |
| workspace_id | uuid | ✅ |  |
| role | public.app_role | ✅ | user |
| invited_by | uuid | ✅ |  |
| created_at | timestamptz | ✅ | now() |
| expires_at | timestamptz |  | now() + interval '30 days' |
| used_at | timestamptz |  |  |

### Constraints
- PK: `invitations_pkey (id)`
- FK: `invitations_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE`
- FK: `invitations_invited_by_fkey (invited_by) REFERENCES public.auth_credentials(id) ON DELETE RESTRICT`

---

## 05.2 `public.kpi_settings`

### DDL

```sql
CREATE TABLE IF NOT EXISTS public.kpi_settings (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  hours_multiplier numeric NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  workspace_id uuid NOT NULL UNIQUE,
  CONSTRAINT kpi_settings_pkey PRIMARY KEY (id),
  CONSTRAINT kpi_settings_workspace_id_fkey
    FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id)
    ON DELETE CASCADE
);
```

### Columns

| Column | Type | NOT NULL | DEFAULT | Constraints |
|---|---|:--:|---|---|
| id | uuid | ✅ | gen_random_uuid() | PK |
| hours_multiplier | numeric | ✅ | 1 |  |
| created_at | timestamptz | ✅ | now() |  |
| updated_at | timestamptz | ✅ | now() |  |
| workspace_id | uuid | ✅ |  | UNIQUE |

### Constraints
- PK: `kpi_settings_pkey (id)`
- UNIQUE (inline): `workspace_id`
- FK: `kpi_settings_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE`

---

## 05.3 `public.profiles`

### DDL

```sql
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE,
  username text UNIQUE,
  full_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  salary numeric DEFAULT 0,
  penalty_percentage numeric DEFAULT 0
    CHECK (penalty_percentage >= 0 AND penalty_percentage <= 100),
  bonus_percentage numeric DEFAULT 0
    CHECK (bonus_percentage >= 0 AND bonus_percentage <= 100),
  safety_score numeric DEFAULT 0,
  safety_score_last_updated timestamptz DEFAULT now(),
  auto_time_enabled boolean NOT NULL DEFAULT false,
  gitlab_username text,
  CONSTRAINT profiles_pkey PRIMARY KEY (id),
  CONSTRAINT profiles_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES public.auth_credentials(id)
    ON DELETE CASCADE
);
```

### Columns

| Column | Type | NOT NULL | DEFAULT | Constraints |
|---|---|:--:|---|---|
| id | uuid | ✅ | gen_random_uuid() | PK |
| user_id | uuid | ✅ |  | UNIQUE |
| username | text |  |  | UNIQUE |
| full_name | text |  |  |  |
| created_at | timestamptz | ✅ | now() |  |
| updated_at | timestamptz | ✅ | now() |  |
| salary | numeric |  | 0 |  |
| penalty_percentage | numeric |  | 0 | CHECK 0..100 |
| bonus_percentage | numeric |  | 0 | CHECK 0..100 |
| safety_score | numeric |  | 0 |  |
| safety_score_last_updated | timestamptz |  | now() |  |
| auto_time_enabled | boolean | ✅ | false |  |
| gitlab_username | text |  |  |  |

### Constraints
- PK: `profiles_pkey (id)`
- UNIQUE (inline): `user_id`
- UNIQUE (inline): `username`
- CHECK: `penalty_percentage >= 0 AND penalty_percentage <= 100`
- CHECK: `bonus_percentage >= 0 AND bonus_percentage <= 100`
- FK: `profiles_user_id_fkey (user_id) REFERENCES public.auth_credentials(id) ON DELETE CASCADE`

---

## 05.4 `public.user_roles`

### DDL

```sql
CREATE TABLE IF NOT EXISTS public.user_roles (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  role public.app_role NOT NULL DEFAULT 'user',
  created_at timestamptz NOT NULL DEFAULT now(),
  workspace_id uuid,
  CONSTRAINT user_roles_pkey PRIMARY KEY (id),
  CONSTRAINT user_roles_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES public.auth_credentials(id)
    ON DELETE CASCADE,
  CONSTRAINT user_roles_workspace_id_fkey
    FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id)
    ON DELETE CASCADE
);
```

### Columns

| Column | Type | NOT NULL | DEFAULT |
|---|---|:--:|---|
| id | uuid | ✅ | gen_random_uuid() |
| user_id | uuid | ✅ |  |
| role | public.app_role | ✅ | user |
| created_at | timestamptz | ✅ | now() |
| workspace_id | uuid |  |  |

### Constraints
- PK: `user_roles_pkey (id)`
- FK: `user_roles_user_id_fkey (user_id) REFERENCES public.auth_credentials(id) ON DELETE CASCADE`
- FK: `user_roles_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE`

---

## 05.5 `public.workspace_members`

### DDL

```sql
CREATE TABLE IF NOT EXISTS public.workspace_members (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role public.app_role NOT NULL DEFAULT 'user',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workspace_members_pkey PRIMARY KEY (id),
  CONSTRAINT workspace_members_workspace_id_fkey
    FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id)
    ON DELETE CASCADE,
  CONSTRAINT workspace_members_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES public.auth_credentials(id)
    ON DELETE CASCADE,
  CONSTRAINT workspace_members_user_id_unique UNIQUE (user_id),
  CONSTRAINT workspace_members_workspace_user_unique UNIQUE (workspace_id, user_id)
);
```

### Columns

| Column | Type | NOT NULL | DEFAULT |
|---|---|:--:|---|
| id | uuid | ✅ | gen_random_uuid() |
| workspace_id | uuid | ✅ |  |
| user_id | uuid | ✅ |  |
| role | public.app_role | ✅ | user |
| created_at | timestamptz | ✅ | now() |

### Constraints
- PK: `workspace_members_pkey (id)`
- UNIQUE: `workspace_members_user_id_unique (user_id)`
- UNIQUE: `workspace_members_workspace_user_unique (workspace_id, user_id)`
- FK: `workspace_members_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE`
- FK: `workspace_members_user_id_fkey (user_id) REFERENCES public.auth_credentials(id) ON DELETE CASCADE`

---

## 05.6 `public.workspace_secrets`

### DDL

```sql
CREATE TABLE IF NOT EXISTS public.workspace_secrets (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  secret_key text NOT NULL,
  secret_value text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workspace_secrets_pkey PRIMARY KEY (id),
  CONSTRAINT workspace_secrets_workspace_id_fkey
    FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id)
    ON DELETE CASCADE
);
```

### Columns

| Column | Type | NOT NULL | DEFAULT |
|---|---|:--:|---|
| id | uuid | ✅ | gen_random_uuid() |
| workspace_id | uuid | ✅ |  |
| secret_key | text | ✅ |  |
| secret_value | text | ✅ |  |
| created_at | timestamptz | ✅ | now() |
| updated_at | timestamptz | ✅ | now() |

### Constraints
- PK: `workspace_secrets_pkey (id)`
- FK: `workspace_secrets_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE`
