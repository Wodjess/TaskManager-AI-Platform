-- Remove workspace functionality from the database

-- Drop workspace-related tables and columns
ALTER TABLE public.tasks DROP COLUMN IF EXISTS workspace_id;

-- Remove workspace-related functions
DROP FUNCTION IF EXISTS public.get_user_workspaces(uuid);
DROP FUNCTION IF EXISTS public.user_is_in_workspace(uuid, uuid);
DROP FUNCTION IF EXISTS public.user_is_workspace_admin(uuid, uuid);

-- Drop workspace tables
DROP TABLE IF EXISTS public.workspace_members;
DROP TABLE IF EXISTS public.workspaces;

-- Clean up user_roles table - remove workspace-specific roles
DELETE FROM public.user_roles WHERE workspace_id IS NOT NULL;
ALTER TABLE public.user_roles DROP COLUMN IF EXISTS workspace_id;

-- Update RLS policies for tasks to be user-based only
DROP POLICY IF EXISTS "Users can view tasks in their workspaces" ON public.tasks;
DROP POLICY IF EXISTS "Users can update their assigned tasks in their workspaces" ON public.tasks;
DROP POLICY IF EXISTS "Workspace admins can manage all tasks in their workspace" ON public.tasks;
DROP POLICY IF EXISTS "Users can create tasks in their workspaces" ON public.tasks;

-- Create new simplified RLS policies for tasks
CREATE POLICY "Users can view all tasks" ON public.tasks FOR SELECT USING (true);
CREATE POLICY "Users can create tasks" ON public.tasks FOR INSERT WITH CHECK (auth.uid() = assigned_by);
CREATE POLICY "Users can update their assigned tasks" ON public.tasks FOR UPDATE USING (auth.uid() = assigned_to OR auth.uid() = assigned_by);
CREATE POLICY "Admins can manage all tasks" ON public.tasks FOR ALL USING (has_role(auth.uid(), 'admin'));

-- Update profiles RLS policies to be simpler
DROP POLICY IF EXISTS "Users can view profiles in their workspaces" ON public.profiles;
CREATE POLICY "Users can view all profiles" ON public.profiles FOR SELECT USING (true);