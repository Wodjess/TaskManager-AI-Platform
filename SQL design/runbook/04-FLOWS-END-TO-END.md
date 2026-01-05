# 04 — End-to-end flows (what “working with the DB” looks like)

Everything here is consistent with the schema. Where behavior is not enforced by constraints, it is stated as *application convention*.

---

## Flow 1 — Identity creation (auth)
1) Insert into `auth_credentials`:
   - `email` (must be unique), `password_hash`
   - `is_active` defaults true
   - `is_super_admin` defaults false

2) (Optional) insert into `profiles` for the user:
   - `profiles.user_id` is UNIQUE (one profile per user)

---

## Flow 2 — Create workspace
1) Insert a workspace:
   - `workspaces.created_by` must be an existing `auth_credentials.id`
   - `workspaces.name` must be unique

2) (Optional) create membership:
   - insert into `workspace_members(workspace_id, user_id, role)`
   - NOTE: `workspace_members.user_id` is UNIQUE → the same user cannot be added to multiple workspaces.

3) (Optional) create role assignment:
   - insert into `user_roles(user_id, role, workspace_id?)`

---

## Flow 3 — Invite user
1) Insert into `invitations(email, workspace_id, role, invited_by)`:
   - `expires_at` defaults to now + 30 days
2) When used:
   - set `used_at = now()` (*application convention*)
   - create `auth_credentials` row (if needed) + `workspace_members` row

---

## Flow 4 — Task lifecycle
1) Create task:
   - `assigned_by` is required and protected by RESTRICT
   - `status` defaults 'pending' (must be in allowed set)
   - `priority` defaults 5 (must be within 0..10)

2) Update task:
   - update `status`, `updated_at` (*application convention*)
   - set `completed_at` when status becomes completed (*application convention*)

---

## Flow 5 — AI verification
Two representations exist in schema:

### 5A) Inline on `tasks`
Write verification results into:
- `last_ai_verification_at`, `last_ai_verification_by`
- `ai_reasoning_summary`, `ai_verification_context`, `ai_full_response`
- `verification_history` (jsonb; defaults to `[]`)

### 5B) Separate job record in `verification_jobs`
Insert job row with:
- `task_id` (optional)
- `repo`, `commit_sha`, `task_description`
- Update `status`, `result`, timestamps (*application convention*)

---

## Flow 6 — Documentation ingestion (queue → updates → embeddings)

1) Queue items:
- Insert into `documentation_queue` with repo/branch/file data.
- `status` defaults `'pending'` (free-form; no CHECK).

2) Track run:
- Insert into `documentation_updates` with counters/progress fields.

3) Store final embedding:
- Insert into `documentation_embeddings(file_path, file_sha, content, embedding, workspace_id)`

**Key uniqueness:**
- Embedded migrations add `UNIQUE(file_path, workspace_id)` and delete duplicates before adding it.

---

## Flow 7 — Daily summaries
- Insert into `daily_summaries(date, summary_data, workspace_id)`
- Embedded migration adds `UNIQUE(date, workspace_id)`.

---

## Flow 8 — AI model settings & defaults
- Insert/update `ai_model_settings` rows per workspace and action.
- Embedded migrations:
  - remap legacy `action_key` values
  - ensure `continue_verification` exists per workspace.

---

## Flow 9 — Secrets & KPI tuning
- `kpi_settings`: one row per workspace (`workspace_id UNIQUE`)
- `workspace_secrets`: workspace-scoped key/value store (no uniqueness on key)

Next: `05-INTEGRITY-QUERIES.md`.
