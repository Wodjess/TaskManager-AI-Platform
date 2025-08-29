-- Simple cleanup - drop workspace tables and related policies

-- Drop all workspace-related policies first (just in case any remain)
DROP POLICY IF EXISTS "Users can view tasks in their workspaces" ON public.tasks;
DROP POLICY IF EXISTS "Users can update their assigned tasks in their workspaces" ON public.tasks;
DROP POLICY IF EXISTS "Workspace admins can manage all tasks in their workspace" ON public.tasks;  
DROP POLICY IF EXISTS "Users can create tasks in their workspaces" ON public.tasks;
DROP POLICY IF EXISTS "Users can view profiles in their workspaces" ON public.profiles;
DROP POLICY IF EXISTS "Users can view workspace members in their workspaces" ON public.workspace_members CASCADE;
DROP POLICY IF EXISTS "Workspace admins can manage workspace members" ON public.workspace_members CASCADE;
DROP POLICY IF EXISTS "Users can join workspaces when invited" ON public.workspace_members CASCADE;
DROP POLICY IF EXISTS "Users can view workspaces they belong to" ON public.workspaces CASCADE;
DROP POLICY IF EXISTS "Workspace admins can update workspaces" ON public.workspaces CASCADE;
DROP POLICY IF EXISTS "Workspace admins can delete workspaces" ON public.workspaces CASCADE;
DROP POLICY IF EXISTS "Authenticated users can create workspaces" ON public.workspaces CASCADE;
DROP POLICY IF EXISTS "Users can view their roles in workspaces they belong to" ON public.user_roles;
DROP POLICY IF EXISTS "Workspace admins can manage user roles in their workspace" ON public.user_roles;

-- Drop workspace tables with cascade to clean up dependencies
DROP TABLE IF EXISTS public.workspace_members CASCADE;
DROP TABLE IF EXISTS public.workspaces CASCADE;

-- Remove workspace-related functions
DROP FUNCTION IF EXISTS public.get_user_workspaces(uuid) CASCADE;
DROP FUNCTION IF EXISTS public.user_is_in_workspace(uuid, uuid) CASCADE;
DROP FUNCTION IF EXISTS public.user_is_workspace_admin(uuid, uuid) CASCADE;

-- Now drop workspace_id column from tasks
ALTER TABLE public.tasks DROP COLUMN IF EXISTS workspace_id;

-- Clean up user_roles table
DELETE FROM public.user_roles WHERE workspace_id IS NOT NULL;
ALTER TABLE public.user_roles DROP COLUMN IF EXISTS workspace_id;

-- Create simple RLS policies for tasks
CREATE POLICY "Users can view all tasks" ON public.tasks FOR SELECT USING (true);
CREATE POLICY "Users can create tasks" ON public.tasks FOR INSERT WITH CHECK (auth.uid() = assigned_by);
CREATE POLICY "Users can update tasks" ON public.tasks FOR UPDATE USING (auth.uid() = assigned_to OR auth.uid() = assigned_by);

-- Create simple profile policy
CREATE POLICY "Users can view all profiles" ON public.profiles FOR SELECT USING (true);

-- Create simple user_roles policies
CREATE POLICY "Users can view their own roles" ON public.user_roles FOR SELECT USING (auth.uid() = user_id);