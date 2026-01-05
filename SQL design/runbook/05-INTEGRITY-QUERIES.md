# 05 — Integrity queries (verify DB invariants)

These queries help confirm the DB state aligns with schema expectations and embedded migrations.

> All queries are plain SQL; adapt schema prefix `public.` if needed.

---

## A) Check workspace membership “one workspace per user” effect

Because the schema has `UNIQUE(user_id)` in `workspace_members`, the following should always be 0:

```sql
SELECT user_id, count(*) AS cnt
FROM public.workspace_members
GROUP BY user_id
HAVING count(*) > 1;
```

---

## B) Check legacy role strings still present (after migration)

The migration normalizes legacy role strings by `role::text IN (...)`.
To detect leftovers:

```sql
SELECT role::text, count(*) FROM public.user_roles
GROUP BY role::text
ORDER BY count(*) DESC;
```

```sql
SELECT role::text, count(*) FROM public.workspace_members
GROUP BY role::text
ORDER BY count(*) DESC;
```

```sql
SELECT role::text, count(*) FROM public.invitations
GROUP BY role::text
ORDER BY count(*) DESC;
```

---

## C) Check embeddings uniqueness by (file_path, workspace_id)

After embedded migration, duplicates should be 0:

```sql
SELECT file_path, workspace_id, count(*) AS cnt
FROM public.documentation_embeddings
GROUP BY file_path, workspace_id
HAVING count(*) > 1;
```

---

## D) Check daily summaries uniqueness by (date, workspace_id)

After embedded migration, duplicates should be 0:

```sql
SELECT date, workspace_id, count(*) AS cnt
FROM public.daily_summaries
GROUP BY date, workspace_id
HAVING count(*) > 1;
```

---

## E) Check that each workspace has `continue_verification` action config

The migration inserts missing rows; verify coverage:

```sql
SELECT w.id AS workspace_id
FROM public.workspaces w
LEFT JOIN public.ai_model_settings s
  ON s.workspace_id = w.id AND s.action_key = 'continue_verification'
WHERE s.id IS NULL;
```

---

## F) Check indexes exist (script-defined list)

```sql
SELECT indexname, tablename
FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname IN (
    'idx_ai_model_settings_workspace_id',
    'idx_daily_summaries_workspace_id',
    'idx_doc_embeddings_workspace_id',
    'idx_doc_queue_workspace_id',
    'idx_doc_updates_workspace_id',
    'idx_invitations_workspace_id',
    'idx_tasks_workspace_id',
    'idx_tasks_assigned_to',
    'idx_tasks_assigned_by',
    'idx_user_roles_user_id',
    'idx_workspace_secrets_workspace_id'
  )
ORDER BY indexname;
```

Next: `06-TROUBLESHOOTING.md`.
