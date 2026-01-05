# 06 — Practical flows (end-to-end) derived from the schema

This is a “how it works” narrative based strictly on what the SQL script defines (tables + constraints + embedded migrations).  
Where behavior is not enforced by constraints, it is labeled as *application convention*.

---

## Flow A — Create a workspace

1) Create an identity in `auth_credentials`
2) Create a workspace in `workspaces` with `created_by = auth_credentials.id`
3) (Optional) Create membership and roles:
   - insert into `workspace_members` for `(workspace_id, user_id, role)`
   - insert into `user_roles` for `(user_id, role, workspace_id?)`

**Constraints to know**
- You cannot delete `auth_credentials(id)` referenced by `workspaces.created_by` because it is `ON DELETE RESTRICT`.
- `workspace_members` has `UNIQUE(user_id)`, so a user can belong to **at most one** workspace.

---

## Flow B — Invite a user to a workspace

1) Insert into `invitations`:
   - `email`, `workspace_id`, `role`, `invited_by`
   - `expires_at` defaults to `now() + 30 days`

2) When the invitation is used:
   - set `used_at = now()` (application convention)
   - create a user row in `auth_credentials` (if not exists) + membership in `workspace_members`

**Constraints to know**
- Workspace deletion cascades and removes invitations.
- Deleting the inviter identity is restricted (`invited_by` is `RESTRICT`).

---

## Flow C — Task lifecycle

1) Create task row in `tasks`:
   - `assigned_by` must exist; `assigned_to` optional
   - `status` defaults to `pending` and is CHECK-limited to:
     `pending | in_progress | completed`
   - `priority` is CHECK-limited to `0..10`

2) Update status and timestamps (application convention):
   - set `status='in_progress'`, update `updated_at`
   - on completion set `status='completed'`, set `completed_at`

**Constraints to know**
- If `assigned_to` user is deleted → becomes NULL.
- If `assigned_by` user is deleted → deletion is blocked while tasks reference it (`RESTRICT`).

---

## Flow D — AI verification for a task

There are two representation options in the schema:

### D1) Inline verification on the task row
Write into `tasks` fields:
- `last_ai_verification_at`, `last_ai_verification_by`
- `ai_reasoning_summary`, `ai_verification_context`, `ai_full_response`
- `verification_history` (jsonb) (defaults to empty array literal)

### D2) Separate job tracking
Insert a row into `verification_jobs`:
- optionally tie it to `tasks.id` via `task_id`
- store `repo`, `commit_sha`, `task_description`
- update `status`, `result`, `error_message`, timestamps (application convention)

**Constraints to know**
- If a task is deleted, related `verification_jobs.task_id` becomes NULL (SET NULL), but the job record stays.

---

## Flow E — Configure models per AI action

1) Create/maintain rows in `ai_model_settings` per workspace and per `action_key`.
2) The embedded migrations do two important things:
   - remap legacy `action_key` values to new naming
   - insert default `continue_verification` model rows per workspace if missing

**Constraints to know**
- If a workspace is deleted, its configs remain but `workspace_id` becomes NULL (`SET NULL`).

---

## Flow F — Documentation ingestion pipeline

### F1) Queue a file job
Insert into `documentation_queue`:
- `job_id`, `file_path`, `repo_name`, `branch_name`, optional `file_content`, optional `commit_sha`
- `status` defaults to `pending`
- timestamps are tracked by `created_at`, `started_at`, `completed_at` (application convention)

### F2) Track a run
Insert into `documentation_updates`:
- `run_date` defaults to now
- counters (`files_processed`, `files_success`, `files_error`, `total_files`)
- `status` default `pending` (nullable column but default is set)

### F3) Store the final embedding
Insert/update `documentation_embeddings` with:
- `file_path`, `file_sha`, `content`, `embedding`, `workspace_id`

**Important constraint added by embedded migrations**
- `UNIQUE(file_path, workspace_id)` is added if missing.
- Before adding it, the script deduplicates to keep only the most recent row per `(file_path, workspace_id)`.

---

## Flow G — Daily summaries

1) Insert into `daily_summaries`:
- `date`, `summary_data`, `workspace_id`

2) Embedded migration adds:
- `UNIQUE(date, workspace_id)` if missing

Meaning:
- Each workspace can have at most one daily summary per date.

---

## Flow H — Secret management

Insert into `workspace_secrets`:
- `secret_key`, `secret_value`, `workspace_id`

**Constraint note**
- The script does NOT enforce `UNIQUE(secret_key, workspace_id)`. If you need that behavior, it must be enforced by application logic or future migrations.

---

## Flow I — KPI tuning

Insert into `kpi_settings`:
- `workspace_id` is UNIQUE → exactly one row per workspace
- `hours_multiplier` default 1
