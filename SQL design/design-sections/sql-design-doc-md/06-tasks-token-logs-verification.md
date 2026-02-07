# 06) Tasks, Token Usage Logs, Verification Jobs

Таблицы:
- `tasks`
- `token_usage_logs`
- `verification_jobs`

---

## 06.1 `public.tasks`

### DDL

```sql
CREATE TABLE IF NOT EXISTS public.tasks (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  title text NOT NULL,
  description text,
  assigned_to uuid,
  assigned_by uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status = ANY (ARRAY['pending','in_progress','completed'])),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  priority integer NOT NULL DEFAULT 5 CHECK (priority >= 0 AND priority <= 10),
  deadline timestamptz,
  canvas_nodes jsonb,
  canvas_edges jsonb,
  estimated_hours numeric,
  github_repo text,
  commit_sha text,
  code_review_passed boolean DEFAULT false,
  last_ai_verification_at timestamptz,
  last_ai_verification_by uuid,
  ai_reasoning_summary jsonb,
  ai_verification_context text,
  ai_full_response jsonb,
  verification_history jsonb DEFAULT '[]'::jsonb,
  file_finder_criteria jsonb DEFAULT '[]'::jsonb,
  branch text,
  workspace_id uuid,
  CONSTRAINT tasks_pkey PRIMARY KEY (id),
  CONSTRAINT tasks_assigned_to_fkey
    FOREIGN KEY (assigned_to) REFERENCES public.auth_credentials(id)
    ON DELETE SET NULL,
  CONSTRAINT tasks_assigned_by_fkey
    FOREIGN KEY (assigned_by) REFERENCES public.auth_credentials(id)
    ON DELETE RESTRICT,
  CONSTRAINT tasks_last_ai_verification_by_fkey
    FOREIGN KEY (last_ai_verification_by) REFERENCES public.auth_credentials(id)
    ON DELETE SET NULL,
  CONSTRAINT tasks_workspace_id_fkey
    FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id)
    ON DELETE SET NULL
);
```

### Columns

| Column | Type | NOT NULL | DEFAULT | Constraints/Notes |
|---|---|:--:|---|---|
| id | uuid | ✅ | gen_random_uuid() | PK |
| title | text | ✅ |  |  |
| description | text |  |  |  |
| assigned_to | uuid |  |  | FK, SET NULL |
| assigned_by | uuid | ✅ |  | FK, RESTRICT |
| status | text | ✅ | pending | CHECK in pending/in_progress/completed |
| created_at | timestamptz | ✅ | now() |  |
| updated_at | timestamptz | ✅ | now() |  |
| completed_at | timestamptz |  |  |  |
| priority | integer | ✅ | 5 | CHECK 0..10 |
| deadline | timestamptz |  |  |  |
| canvas_nodes | jsonb |  |  |  |
| canvas_edges | jsonb |  |  |  |
| estimated_hours | numeric |  |  |  |
| github_repo | text |  |  |  |
| commit_sha | text |  |  |  |
| code_review_passed | boolean |  | false | nullable (нет NOT NULL) |
| last_ai_verification_at | timestamptz |  |  |  |
| last_ai_verification_by | uuid |  |  | FK, SET NULL |
| ai_reasoning_summary | jsonb |  |  |  |
| ai_verification_context | text |  |  |  |
| ai_full_response | jsonb |  |  |  |
| verification_history | jsonb |  | []::jsonb |  |
| file_finder_criteria | jsonb |  | []::jsonb |  |
| branch | text |  |  |  |
| workspace_id | uuid |  |  | FK, SET NULL |

### Constraints
- PK: `tasks_pkey (id)`
- CHECK: `status = ANY (ARRAY['pending','in_progress','completed'])`
- CHECK: `priority >= 0 AND priority <= 10`
- FK: `tasks_assigned_to_fkey (assigned_to) REFERENCES public.auth_credentials(id) ON DELETE SET NULL`
- FK: `tasks_assigned_by_fkey (assigned_by) REFERENCES public.auth_credentials(id) ON DELETE RESTRICT`
- FK: `tasks_last_ai_verification_by_fkey (last_ai_verification_by) REFERENCES public.auth_credentials(id) ON DELETE SET NULL`
- FK: `tasks_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE SET NULL`

---

## 06.2 `public.token_usage_logs`

### DDL

```sql
CREATE TABLE IF NOT EXISTS public.token_usage_logs (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  action_key text NOT NULL,
  model_name text NOT NULL,
  prompt_tokens integer DEFAULT 0,
  completion_tokens integer DEFAULT 0,
  total_tokens integer DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  workspace_id uuid,
  CONSTRAINT token_usage_logs_pkey PRIMARY KEY (id),
  CONSTRAINT token_usage_logs_workspace_id_fkey
    FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id)
    ON DELETE SET NULL
);
```

### Columns

| Column | Type | NOT NULL | DEFAULT |
|---|---|:--:|---|
| id | uuid | ✅ | gen_random_uuid() |
| action_key | text | ✅ |  |
| model_name | text | ✅ |  |
| prompt_tokens | integer |  | 0 |
| completion_tokens | integer |  | 0 |
| total_tokens | integer |  | 0 |
| created_at | timestamptz | ✅ | now() |
| workspace_id | uuid |  |  |

### Constraints
- PK: `token_usage_logs_pkey (id)`
- FK: `token_usage_logs_workspace_id_fkey (workspace_id) REFERENCES public.workspaces(id) ON DELETE SET NULL`

---

## 06.3 `public.verification_jobs`

### DDL

```sql
CREATE TABLE IF NOT EXISTS public.verification_jobs (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  task_id uuid,
  repo text NOT NULL,
  commit_sha text NOT NULL,
  task_description text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  result jsonb,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CONSTRAINT verification_jobs_pkey PRIMARY KEY (id),
  CONSTRAINT verification_jobs_task_id_fkey
    FOREIGN KEY (task_id) REFERENCES public.tasks(id)
    ON DELETE SET NULL
);
```

### Columns

| Column | Type | NOT NULL | DEFAULT |
|---|---|:--:|---|
| id | uuid | ✅ | gen_random_uuid() |
| task_id | uuid |  |  |
| repo | text | ✅ |  |
| commit_sha | text | ✅ |  |
| task_description | text | ✅ |  |
| status | text | ✅ | pending |
| result | jsonb |  |  |
| error_message | text |  |  |
| created_at | timestamptz | ✅ | now() |
| updated_at | timestamptz | ✅ | now() |
| completed_at | timestamptz |  |  |

### Constraints
- PK: `verification_jobs_pkey (id)`
- FK: `verification_jobs_task_id_fkey (task_id) REFERENCES public.tasks(id) ON DELETE SET NULL`
