# 00 — Start here

**Source of truth:** `/source/schema.sql` (the provided migration script).  
This runbook explains how the DB works **strictly from what the script defines**: tables, columns, constraints, foreign keys, indexes, and embedded migration behavior.

## What this DB supports (high level)
- Authentication identities: `public.auth_credentials`
- Workspaces / tenancy boundary: `public.workspaces`
- Membership, roles, invitations: `public.workspace_members`, `public.user_roles`, `public.invitations`, plus optional `public.profiles`
- Tasks + AI verification metadata: `public.tasks`, `public.verification_jobs`
- AI settings + token accounting: `public.ai_model_settings`, `public.ai_writer_settings`, `public.token_usage_logs`
- Documentation ingestion pipeline: `public.documentation_queue`, `public.documentation_updates`, `public.documentation_embeddings`
- Workspace tuning & secrets: `public.kpi_settings`, `public.workspace_secrets`
- Daily summaries: `public.daily_summaries`

## “Hard guarantees” vs “conventions”
- **Hard guarantees** are enforced by constraints in the script (PK/UNIQUE/CHECK/FK).
- **Conventions** are typical behaviors implied by column names/defaults (e.g., updating `updated_at`) but are *not enforced* by constraints.

Next: read `01-DOMAIN-MODEL.md`.
