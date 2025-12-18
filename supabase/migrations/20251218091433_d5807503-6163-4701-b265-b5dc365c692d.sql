
-- =====================================================
-- PHASE 1: DATABASE ARCHITECTURE (TABLES)
-- =====================================================

-- 1.2 Create workspaces table
CREATE TABLE public.workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  description text,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  is_active boolean NOT NULL DEFAULT true
);

-- 1.3 Create workspace_secrets table
CREATE TABLE public.workspace_secrets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  secret_key text NOT NULL,
  secret_value text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id, secret_key)
);

-- 1.4 Create workspace_members table (using 'user' as default instead of 'workspace_user')
CREATE TABLE public.workspace_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  role app_role NOT NULL DEFAULT 'user',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id, user_id)
);

-- 1.5 Create invitations table
CREATE TABLE public.invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  role app_role NOT NULL DEFAULT 'user',
  invited_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz DEFAULT (now() + interval '30 days'),
  used_at timestamptz,
  UNIQUE(email, workspace_id)
);

-- 1.6 Add workspace_id to existing tables
ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS workspace_id uuid REFERENCES public.workspaces(id);
ALTER TABLE public.daily_summaries ADD COLUMN IF NOT EXISTS workspace_id uuid REFERENCES public.workspaces(id);
ALTER TABLE public.documentation_embeddings ADD COLUMN IF NOT EXISTS workspace_id uuid REFERENCES public.workspaces(id);
ALTER TABLE public.ai_model_settings ADD COLUMN IF NOT EXISTS workspace_id uuid REFERENCES public.workspaces(id);
ALTER TABLE public.user_roles ADD COLUMN IF NOT EXISTS workspace_id uuid REFERENCES public.workspaces(id);

-- Enable RLS on new tables
ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;

-- =====================================================
-- PHASE 2: SECURITY FUNCTIONS
-- =====================================================

-- 2.1 Function to check if user is super_admin
CREATE OR REPLACE FUNCTION public.is_super_admin(_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id
      AND role = 'super_admin'::app_role
      AND workspace_id IS NULL
  )
$$;

-- 2.2 Function to check if user is workspace_admin
CREATE OR REPLACE FUNCTION public.is_workspace_admin(_user_id uuid, _workspace_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.workspace_members
    WHERE user_id = _user_id 
      AND workspace_id = _workspace_id 
      AND role IN ('workspace_admin'::app_role, 'admin'::app_role)
  ) OR public.is_super_admin(_user_id)
$$;

-- 2.3 Function to check membership in workspace
CREATE OR REPLACE FUNCTION public.is_workspace_member(_user_id uuid, _workspace_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.workspace_members
    WHERE user_id = _user_id AND workspace_id = _workspace_id
  ) OR public.is_super_admin(_user_id)
$$;

-- 2.4 Function to get user's workspaces
CREATE OR REPLACE FUNCTION public.get_user_workspaces(_user_id uuid DEFAULT auth.uid())
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT workspace_id FROM public.workspace_members WHERE user_id = _user_id
$$;

-- =====================================================
-- PHASE 3: RLS POLICIES
-- =====================================================

-- 3.1 RLS for workspaces
CREATE POLICY "Super admin can manage all workspaces"
  ON public.workspaces FOR ALL
  USING (public.is_super_admin(auth.uid()));

CREATE POLICY "Members can view their workspaces"
  ON public.workspaces FOR SELECT
  USING (
    id IN (SELECT public.get_user_workspaces(auth.uid()))
  );

-- 3.2 RLS for workspace_secrets
CREATE POLICY "Super admin can manage all secrets"
  ON public.workspace_secrets FOR ALL
  USING (public.is_super_admin(auth.uid()));

CREATE POLICY "Workspace admins can manage their secrets"
  ON public.workspace_secrets FOR ALL
  USING (public.is_workspace_admin(auth.uid(), workspace_id));

-- 3.3 RLS for workspace_members
CREATE POLICY "Super admin can manage all members"
  ON public.workspace_members FOR ALL
  USING (public.is_super_admin(auth.uid()));

CREATE POLICY "Workspace admins can manage members"
  ON public.workspace_members FOR ALL
  USING (public.is_workspace_admin(auth.uid(), workspace_id));

CREATE POLICY "Members can view workspace members"
  ON public.workspace_members FOR SELECT
  USING (public.is_workspace_member(auth.uid(), workspace_id));

-- 3.4 RLS for invitations
CREATE POLICY "Super admin can manage all invitations"
  ON public.invitations FOR ALL
  USING (public.is_super_admin(auth.uid()));

CREATE POLICY "Workspace admins can create user invitations"
  ON public.invitations FOR INSERT
  WITH CHECK (
    public.is_workspace_admin(auth.uid(), workspace_id) 
    AND role IN ('workspace_user'::app_role, 'user'::app_role)
  );

CREATE POLICY "Workspace admins can view their invitations"
  ON public.invitations FOR SELECT
  USING (public.is_workspace_admin(auth.uid(), workspace_id));

CREATE POLICY "Anyone can check their own invitation"
  ON public.invitations FOR SELECT
  USING (lower(email) = lower(auth.email()));

-- 3.5 Update tasks RLS - drop old and create new
DROP POLICY IF EXISTS "Admins can delete any task" ON public.tasks;
DROP POLICY IF EXISTS "Admins can update any task" ON public.tasks;
DROP POLICY IF EXISTS "Admins can view all tasks" ON public.tasks;
DROP POLICY IF EXISTS "Users can create tasks" ON public.tasks;
DROP POLICY IF EXISTS "Users can update tasks" ON public.tasks;
DROP POLICY IF EXISTS "Users can view assigned tasks" ON public.tasks;

CREATE POLICY "Super admin can manage all tasks"
  ON public.tasks FOR ALL
  USING (public.is_super_admin(auth.uid()));

CREATE POLICY "Workspace admins can manage workspace tasks"
  ON public.tasks FOR ALL
  USING (public.is_workspace_admin(auth.uid(), workspace_id));

CREATE POLICY "Users can view assigned tasks"
  ON public.tasks FOR SELECT
  USING (
    public.is_workspace_member(auth.uid(), workspace_id)
    AND (assigned_to = auth.uid() OR assigned_by = auth.uid())
  );

CREATE POLICY "Users can update their assigned tasks"
  ON public.tasks FOR UPDATE
  USING (
    public.is_workspace_member(auth.uid(), workspace_id)
    AND assigned_to = auth.uid()
  );

-- =====================================================
-- PHASE 4: DATA MIGRATION
-- =====================================================

-- 4.1 Create "BrightMinds WorkSpace"
INSERT INTO public.workspaces (id, name, description, created_by)
VALUES (
  'a0000000-0000-0000-0000-000000000001',
  'BrightMinds WorkSpace', 
  'Основной workspace команды BrightMinds',
  '90a4d43f-a67a-4dd3-819a-2fc62c434f43'
);

-- 4.2 Set super_admin role for tsn31mail.23@gmail.com (global role, no workspace)
UPDATE public.user_roles 
SET role = 'super_admin'::app_role, workspace_id = NULL
WHERE user_id = '90a4d43f-a67a-4dd3-819a-2fc62c434f43';

-- 4.3 Migrate all existing users to workspace_members
INSERT INTO public.workspace_members (workspace_id, user_id, role)
SELECT 
  'a0000000-0000-0000-0000-000000000001',
  ur.user_id,
  CASE 
    WHEN ur.role = 'admin'::app_role THEN 'workspace_admin'::app_role 
    ELSE 'user'::app_role 
  END
FROM public.user_roles ur
WHERE ur.user_id != '90a4d43f-a67a-4dd3-819a-2fc62c434f43'
ON CONFLICT (workspace_id, user_id) DO NOTHING;

-- Also add super_admin as workspace_admin in BrightMinds
INSERT INTO public.workspace_members (workspace_id, user_id, role)
VALUES ('a0000000-0000-0000-0000-000000000001', '90a4d43f-a67a-4dd3-819a-2fc62c434f43', 'workspace_admin'::app_role)
ON CONFLICT (workspace_id, user_id) DO NOTHING;

-- 4.4 Migrate existing tasks to BrightMinds workspace
UPDATE public.tasks 
SET workspace_id = 'a0000000-0000-0000-0000-000000000001'
WHERE workspace_id IS NULL;

-- 4.5 Migrate existing daily_summaries to BrightMinds workspace
UPDATE public.daily_summaries 
SET workspace_id = 'a0000000-0000-0000-0000-000000000001'
WHERE workspace_id IS NULL;

-- 4.6 Migrate existing documentation_embeddings to BrightMinds workspace
UPDATE public.documentation_embeddings 
SET workspace_id = 'a0000000-0000-0000-0000-000000000001'
WHERE workspace_id IS NULL;

-- 4.7 Migrate existing ai_model_settings to BrightMinds workspace
UPDATE public.ai_model_settings 
SET workspace_id = 'a0000000-0000-0000-0000-000000000001'
WHERE workspace_id IS NULL;

-- 4.8 Create indexes for performance
CREATE INDEX IF NOT EXISTS idx_workspace_members_user ON public.workspace_members(user_id);
CREATE INDEX IF NOT EXISTS idx_workspace_members_workspace ON public.workspace_members(workspace_id);
CREATE INDEX IF NOT EXISTS idx_invitations_email ON public.invitations(lower(email));
CREATE INDEX IF NOT EXISTS idx_tasks_workspace ON public.tasks(workspace_id);
CREATE INDEX IF NOT EXISTS idx_daily_summaries_workspace ON public.daily_summaries(workspace_id);

-- Trigger for updated_at on workspaces
CREATE TRIGGER update_workspaces_updated_at
  BEFORE UPDATE ON public.workspaces
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- Trigger for updated_at on workspace_secrets
CREATE TRIGGER update_workspace_secrets_updated_at
  BEFORE UPDATE ON public.workspace_secrets
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();
