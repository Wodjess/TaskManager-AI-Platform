# 04) AI & Documentation tables

Раздел покрывает таблицы из секции скрипта:

```sql
-- 3) Tables referencing workspaces / auth_credentials
```

Только подмножество, относящееся к AI и документации:
- `ai_model_settings`
- `ai_writer_settings`
- `daily_summaries`
- `documentation_embeddings`
- `documentation_queue`
- `documentation_updates`

---

## 04.1 `public.ai_model_settings`

### DDL

```sql
CREATE TABLE IF NOT EXISTS public.ai_model_settings (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  action_key text NOT NULL,
  action_name text NOT NULL,
  model_name text NOT NULL,
  api_endpoint text NOT NULL DEFAULT 'https://api.openai.com/v1/chat/completions',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  api_provider text NOT NULL DEFAULT 'openai',
  workspace_id uuid,
  CONSTRAINT ai_model_settings_pkey PRIMARY KEY (id),
  CONSTRAINT ai_model_settings_workspace_id_fkey
    FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id)
    ON DELETE SET NULL
);
```

### Columns

| Column | Type | NOT NULL | DEFAULT |
|---|---|:--:|---|
| id | uuid | ✅ | gen_random_uuid() |
| action_key | text | ✅ |  |
| action_name | text | ✅ |  |
| model_name | text | ✅ |  |
| api_endpoint | text | ✅ | https://api.openai.com/v1/chat/completions |
| created_at | timestamptz | ✅ | now() |
| updated_at | timestamptz | ✅ | now() |
| api_provider | text | ✅ | openai |
| workspace_id | uuid |  |  |

### Constraints
- PK: `ai_model_settings_pkey (id)`
- FK: `ai_model_settings_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE SET NULL`

---

## 04.2 `public.ai_writer_settings`

### DDL

```sql
CREATE TABLE IF NOT EXISTS public.ai_writer_settings (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  days_period integer NOT NULL DEFAULT 7
    CHECK (days_period = ANY (ARRAY[1,3,7])),
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(),
  workspace_id uuid UNIQUE,
  CONSTRAINT ai_writer_settings_pkey PRIMARY KEY (id),
  CONSTRAINT ai_writer_settings_workspace_id_fkey
    FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id)
    ON DELETE CASCADE
);
```

### Columns

| Column | Type | NOT NULL | DEFAULT | Constraints |
|---|---|:--:|---|---|
| id | uuid | ✅ | gen_random_uuid() | PK |
| days_period | integer | ✅ | 7 | CHECK in {1,3,7} |
| enabled | boolean | ✅ | true |  |
| created_at | timestamptz |  | now() |  |
| updated_at | timestamptz |  | now() |  |
| workspace_id | uuid |  |  | UNIQUE |

### Constraints
- PK: `ai_writer_settings_pkey (id)`
- CHECK: `days_period = ANY (ARRAY[1,3,7])`
- UNIQUE (inline): `workspace_id`
- FK: `ai_writer_settings_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE`

---

## 04.3 `public.daily_summaries`

### DDL

```sql
CREATE TABLE IF NOT EXISTS public.daily_summaries (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  date date NOT NULL,
  summary_data jsonb NOT NULL,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(),
  workspace_id uuid,
  CONSTRAINT daily_summaries_pkey PRIMARY KEY (id),
  CONSTRAINT daily_summaries_workspace_id_fkey
    FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id)
    ON DELETE CASCADE
);
```

### Columns

| Column | Type | NOT NULL | DEFAULT |
|---|---|:--:|---|
| id | uuid | ✅ | gen_random_uuid() |
| date | date | ✅ |  |
| summary_data | jsonb | ✅ |  |
| created_at | timestamptz |  | now() |
| updated_at | timestamptz |  | now() |
| workspace_id | uuid |  |  |

### Constraints
- PK: `daily_summaries_pkey (id)`
- FK: `daily_summaries_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE`

> UNIQUE `(date, workspace_id)` добавляется отдельным шагом в разделе `08-embedded-migrations-3-2.md`.

---

## 04.4 `public.documentation_embeddings`

### DDL

```sql
CREATE TABLE IF NOT EXISTS public.documentation_embeddings (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  file_path text NOT NULL,
  file_sha text NOT NULL,
  content text NOT NULL,
  embedding vector(1536) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  workspace_id uuid,
  CONSTRAINT documentation_embeddings_pkey PRIMARY KEY (id),
  CONSTRAINT documentation_embeddings_workspace_id_fkey
    FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id)
    ON DELETE CASCADE
);
```

### Columns

| Column | Type | NOT NULL | DEFAULT |
|---|---|:--:|---|
| id | uuid | ✅ | gen_random_uuid() |
| file_path | text | ✅ |  |
| file_sha | text | ✅ |  |
| content | text | ✅ |  |
| embedding | vector(1536) | ✅ |  |
| created_at | timestamptz | ✅ | now() |
| updated_at | timestamptz | ✅ | now() |
| workspace_id | uuid |  |  |

### Constraints
- PK: `documentation_embeddings_pkey (id)`
- FK: `documentation_embeddings_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE`

> UNIQUE `(file_path, workspace_id)` добавляется отдельным шагом в разделе `07-embedded-migrations-3-1.md`.

---

## 04.5 `public.documentation_queue`

### DDL

```sql
CREATE TABLE IF NOT EXISTS public.documentation_queue (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL,
  file_path text NOT NULL,
  file_content text,
  repo_name text NOT NULL,
  branch_name text NOT NULL,
  commit_sha text,
  status text NOT NULL DEFAULT 'pending',
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  workspace_id uuid,
  CONSTRAINT documentation_queue_pkey PRIMARY KEY (id),
  CONSTRAINT documentation_queue_workspace_id_fkey
    FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id)
    ON DELETE CASCADE
);
```

### Columns

| Column | Type | NOT NULL | DEFAULT |
|---|---|:--:|---|
| id | uuid | ✅ | gen_random_uuid() |
| job_id | uuid | ✅ |  |
| file_path | text | ✅ |  |
| file_content | text |  |  |
| repo_name | text | ✅ |  |
| branch_name | text | ✅ |  |
| commit_sha | text |  |  |
| status | text | ✅ | pending |
| error_message | text |  |  |
| created_at | timestamptz | ✅ | now() |
| started_at | timestamptz |  |  |
| completed_at | timestamptz |  |  |
| workspace_id | uuid |  |  |

### Constraints
- PK: `documentation_queue_pkey (id)`
- FK: `documentation_queue_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE`

---

## 04.6 `public.documentation_updates`

### DDL

```sql
CREATE TABLE IF NOT EXISTS public.documentation_updates (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  run_date timestamptz NOT NULL DEFAULT now(),
  files_processed integer NOT NULL DEFAULT 0,
  files_success integer NOT NULL DEFAULT 0,
  files_error integer NOT NULL DEFAULT 0,
  details jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  status text DEFAULT 'pending',
  total_files integer DEFAULT 0,
  current_file text,
  workspace_id uuid,
  CONSTRAINT documentation_updates_pkey PRIMARY KEY (id),
  CONSTRAINT documentation_updates_workspace_id_fkey
    FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id)
    ON DELETE CASCADE
);
```

### Columns

| Column | Type | NOT NULL | DEFAULT |
|---|---|:--:|---|
| id | uuid | ✅ | gen_random_uuid() |
| run_date | timestamptz | ✅ | now() |
| files_processed | integer | ✅ | 0 |
| files_success | integer | ✅ | 0 |
| files_error | integer | ✅ | 0 |
| details | jsonb |  |  |
| created_at | timestamptz | ✅ | now() |
| status | text |  | pending |
| total_files | integer |  | 0 |
| current_file | text |  |  |
| workspace_id | uuid |  |  |

### Constraints
- PK: `documentation_updates_pkey (id)`
- FK: `documentation_updates_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE CASCADE`
