BEGIN;

-- ----------------------------
-- 0) Extensions
-- ----------------------------
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Если pgvector не нужен или не установлен — закомментируй
CREATE EXTENSION IF NOT EXISTS vector;

-- ----------------------------
-- 1) Types
-- ----------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE t.typname = 'app_role' AND n.nspname = 'public'
  ) THEN
    CREATE TYPE public.app_role AS ENUM ('user', 'admin');
  END IF;
END $$;

-- ----------------------------
-- 2) Base tables (auth + workspaces)
-- ----------------------------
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

-- ----------------------------
-- 3) Tables referencing workspaces / auth_credentials
-- ----------------------------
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

CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  endpoint text NOT NULL,
  p256dh text NOT NULL,
  auth text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT push_subscriptions_pkey PRIMARY KEY (id),
  CONSTRAINT uq_push_subscriptions_user_endpoint UNIQUE (user_id, endpoint),
  CONSTRAINT push_subscriptions_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES public.auth_credentials(id)
    ON DELETE CASCADE
);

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

CREATE TABLE IF NOT EXISTS public.invitations (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  email text NOT NULL,
  workspace_id uuid NOT NULL,
  role public.app_role NOT NULL DEFAULT 'user',
  invited_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz DEFAULT (now() + interval '30 days'),
  confirm_token_hash text,
  email_confirmed_at timestamptz,
  used_at timestamptz,
  CONSTRAINT invitations_pkey PRIMARY KEY (id),
  CONSTRAINT invitations_workspace_id_fkey
    FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id)
    ON DELETE CASCADE,
  CONSTRAINT invitations_invited_by_fkey
    FOREIGN KEY (invited_by) REFERENCES public.auth_credentials(id)
    ON DELETE RESTRICT
);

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

CREATE TABLE IF NOT EXISTS public.problem_reports (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  task_id uuid NOT NULL,
  reporter_id uuid NOT NULL,
  assigned_admin_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'open'
    CHECK (status = ANY (ARRAY['open','resolved'])),
  summary text NOT NULL,
  details text,
  payload jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid,
  resolution_note text,
  telegram_chat_id bigint,
  telegram_message_id bigint,
  CONSTRAINT problem_reports_pkey PRIMARY KEY (id),
  CONSTRAINT problem_reports_workspace_id_fkey
    FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id)
    ON DELETE CASCADE,
  CONSTRAINT problem_reports_task_id_fkey
    FOREIGN KEY (task_id) REFERENCES public.tasks(id)
    ON DELETE CASCADE,
  CONSTRAINT problem_reports_reporter_id_fkey
    FOREIGN KEY (reporter_id) REFERENCES public.auth_credentials(id)
    ON DELETE RESTRICT,
  CONSTRAINT problem_reports_assigned_admin_id_fkey
    FOREIGN KEY (assigned_admin_id) REFERENCES public.auth_credentials(id)
    ON DELETE RESTRICT,
  CONSTRAINT problem_reports_resolved_by_fkey
    FOREIGN KEY (resolved_by) REFERENCES public.auth_credentials(id)
    ON DELETE SET NULL
);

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

-- ----------------------------
-- 3.1) Embedded migrations (safe & idempotent)
-- ----------------------------

ALTER TABLE public.auth_credentials
  ADD COLUMN IF NOT EXISTS is_super_admin boolean NOT NULL DEFAULT false;

UPDATE public.auth_credentials ac
SET is_super_admin = true
WHERE ac.id IN (
  SELECT ur.user_id
  FROM public.user_roles ur
  WHERE ur.role::text = 'super_admin'
);

UPDATE public.user_roles
SET role = 'admin'
WHERE role::text IN ('super_admin','workspace_admin');

UPDATE public.user_roles
SET role = 'user'
WHERE role::text IN ('workspace_user');

UPDATE public.workspace_members
SET role = 'admin'
WHERE role::text IN ('super_admin','workspace_admin');

UPDATE public.workspace_members
SET role = 'user'
WHERE role::text IN ('workspace_user');

UPDATE public.invitations
SET role = 'admin'
WHERE role::text IN ('super_admin','workspace_admin');

UPDATE public.invitations
SET role = 'user'
WHERE role::text IN ('workspace_user');

ALTER TABLE public.invitations
  ADD COLUMN IF NOT EXISTS confirm_token_hash text;

ALTER TABLE public.invitations
  ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;

WITH ranked_embeddings AS (
  SELECT
    id,
    row_number() OVER (
      PARTITION BY file_path, workspace_id
      ORDER BY updated_at DESC, created_at DESC, id DESC
    ) AS rn
  FROM public.documentation_embeddings
)
DELETE FROM public.documentation_embeddings de
USING ranked_embeddings re
WHERE de.id = re.id
  AND re.rn > 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class r ON r.oid = c.conrelid
    JOIN pg_namespace ns ON ns.oid = r.relnamespace
    WHERE ns.nspname = 'public'
      AND r.relname = 'documentation_embeddings'
      AND c.contype = 'u'
      AND pg_get_constraintdef(c.oid) LIKE 'UNIQUE (file_path, workspace_id)%'
  ) THEN
    ALTER TABLE public.documentation_embeddings
      ADD CONSTRAINT documentation_embeddings_file_path_workspace_key
      UNIQUE (file_path, workspace_id);
  END IF;
END $$;

UPDATE public.ai_model_settings
SET action_key = CASE action_key
  WHEN 'task_verification' THEN 'code_verification'
  WHEN 'task_estimation' THEN 'task_hours_estimation'
  WHEN 'commit_hours' THEN 'commit_hours_estimation'
  WHEN 'documentation_update' THEN 'documentation_generation'
  WHEN 'documentation_index' THEN 'documentation_embeddings'
  WHEN 'tasks_knowledge' THEN 'tasks_knowledge_chat'
  ELSE action_key
END
WHERE action_key IN (
  'task_verification',
  'task_estimation',
  'commit_hours',
  'documentation_update',
  'documentation_index',
  'tasks_knowledge'
);

-- ----------------------------
-- 3.2) ✅ New дополнение
-- ----------------------------

-- Add continue_verification action model defaults for each workspace
INSERT INTO public.ai_model_settings (action_key, action_name, model_name, api_provider, workspace_id)
SELECT 'continue_verification', 'Продолжение верификации кода', 'gpt-5.1-codex-max', 'openai', w.id
FROM public.workspaces w
WHERE NOT EXISTS (
  SELECT 1
  FROM public.ai_model_settings s
  WHERE s.workspace_id = w.id
    AND s.action_key = 'continue_verification'
);

-- Ensure unique (date, workspace_id) on daily_summaries
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class r ON r.oid = c.conrelid
    JOIN pg_namespace ns ON ns.oid = r.relnamespace
    WHERE ns.nspname = 'public'
      AND r.relname = 'daily_summaries'
      AND c.contype = 'u'
      AND pg_get_constraintdef(c.oid) LIKE 'UNIQUE (date, workspace_id)%'
  ) THEN
    ALTER TABLE public.daily_summaries
      ADD CONSTRAINT daily_summaries_date_workspace_key UNIQUE (date, workspace_id);
  END IF;
END $$;

-- ----------------------------
-- 4) Indexes
-- ----------------------------
CREATE INDEX IF NOT EXISTS idx_ai_model_settings_workspace_id ON public.ai_model_settings(workspace_id);
CREATE INDEX IF NOT EXISTS idx_daily_summaries_workspace_id ON public.daily_summaries(workspace_id);
CREATE INDEX IF NOT EXISTS idx_doc_embeddings_workspace_id ON public.documentation_embeddings(workspace_id);
CREATE INDEX IF NOT EXISTS idx_doc_queue_workspace_id ON public.documentation_queue(workspace_id);
CREATE INDEX IF NOT EXISTS idx_doc_updates_workspace_id ON public.documentation_updates(workspace_id);
CREATE INDEX IF NOT EXISTS idx_invitations_workspace_id ON public.invitations(workspace_id);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id ON public.push_subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_tasks_workspace_id ON public.tasks(workspace_id);
CREATE INDEX IF NOT EXISTS idx_tasks_assigned_to ON public.tasks(assigned_to);
CREATE INDEX IF NOT EXISTS idx_tasks_assigned_by ON public.tasks(assigned_by);
CREATE INDEX IF NOT EXISTS idx_user_roles_user_id ON public.user_roles(user_id);
CREATE INDEX IF NOT EXISTS idx_workspace_secrets_workspace_id ON public.workspace_secrets(workspace_id);

COMMIT;
