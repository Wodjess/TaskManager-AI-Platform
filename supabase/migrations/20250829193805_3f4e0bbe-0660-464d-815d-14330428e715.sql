-- Remove ALL workspace functionality - fix function ambiguity

-- Drop ALL workspace-related policies first
DROP POLICY IF EXISTS "Users can view tasks in their workspaces" ON public.tasks;
DROP POLICY IF EXISTS "Users can update their assigned tasks in their workspaces" ON public.tasks;
DROP POLICY IF EXISTS "Workspace admins can manage all tasks in their workspace" ON public.tasks;  
DROP POLICY IF EXISTS "Users can create tasks in their workspaces" ON public.tasks;
DROP POLICY IF EXISTS "Users can view profiles in their workspaces" ON public.profiles;
DROP POLICY IF EXISTS "Users can view workspace members in their workspaces" ON public.workspace_members;
DROP POLICY IF EXISTS "Workspace admins can manage workspace members" ON public.workspace_members;
DROP POLICY IF EXISTS "Users can join workspaces when invited" ON public.workspace_members;
DROP POLICY IF EXISTS "Users can view workspaces they belong to" ON public.workspaces;
DROP POLICY IF EXISTS "Workspace admins can update workspaces" ON public.workspaces;
DROP POLICY IF EXISTS "Workspace admins can delete workspaces" ON public.workspaces;
DROP POLICY IF EXISTS "Authenticated users can create workspaces" ON public.workspaces;
DROP POLICY IF EXISTS "Users can view their roles in workspaces they belong to" ON public.user_roles;
DROP POLICY IF EXISTS "Workspace admins can manage user roles in their workspace" ON public.user_roles;

-- Now remove workspace-related functions
DROP FUNCTION IF EXISTS public.get_user_workspaces(uuid);
DROP FUNCTION IF EXISTS public.user_is_in_workspace(uuid, uuid);
DROP FUNCTION IF EXISTS public.user_is_workspace_admin(uuid, uuid);

-- Drop workspace_id column from tasks
ALTER TABLE public.tasks DROP COLUMN IF EXISTS workspace_id;

-- Clean up user_roles table - remove workspace-specific roles first, then column
DELETE FROM public.user_roles WHERE workspace_id IS NOT NULL;
ALTER TABLE public.user_roles DROP COLUMN IF EXISTS workspace_id;

-- Drop workspace tables
DROP TABLE IF EXISTS public.workspace_members;
DROP TABLE IF EXISTS public.workspaces;

-- Create new simplified RLS policies for tasks
CREATE POLICY "Users can view all tasks" ON public.tasks FOR SELECT USING (true);
CREATE POLICY "Users can create tasks" ON public.tasks FOR INSERT WITH CHECK (auth.uid() = assigned_by);
CREATE POLICY "Users can update their assigned tasks" ON public.tasks FOR UPDATE USING (auth.uid() = assigned_to OR auth.uid() = assigned_by);
CREATE POLICY "Admins can manage all tasks" ON public.tasks FOR ALL USING (has_role(auth.uid(), 'admin'::app_role));

-- Create simple profile policy
CREATE POLICY "Users can view all profiles" ON public.profiles FOR SELECT USING (true);

-- Create simple user_roles policies
CREATE POLICY "Users can view their own roles" ON public.user_roles FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "Admins can manage all roles" ON public.user_roles FOR ALL USING (has_role(auth.uid(), 'admin'::app_role));