-- Fix infinite recursion in workspace_members policies by using security definer functions

-- Create security definer function to check if user is in workspace
CREATE OR REPLACE FUNCTION public.user_is_in_workspace(_user_id uuid, _workspace_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.workspace_members 
    WHERE workspace_id = _workspace_id AND user_id = _user_id
  )
$function$;

-- Create security definer function to check if user is workspace admin
CREATE OR REPLACE FUNCTION public.user_is_workspace_admin(_user_id uuid, _workspace_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.workspace_members 
    WHERE workspace_id = _workspace_id 
    AND user_id = _user_id 
    AND role = 'admin'
  )
$function$;

-- Drop and recreate workspace_members policies to fix recursion
DROP POLICY IF EXISTS "Users can view workspace members they belong to" ON public.workspace_members;
DROP POLICY IF EXISTS "Workspace admins can manage members" ON public.workspace_members;
DROP POLICY IF EXISTS "Users can join workspaces when invited" ON public.workspace_members;

-- Create new non-recursive policies for workspace_members
CREATE POLICY "Users can view workspace members in their workspaces" 
ON public.workspace_members 
FOR SELECT 
USING (public.user_is_in_workspace(auth.uid(), workspace_id));

CREATE POLICY "Workspace admins can manage workspace members" 
ON public.workspace_members 
FOR ALL 
USING (public.user_is_workspace_admin(auth.uid(), workspace_id));

CREATE POLICY "Users can join workspaces when invited" 
ON public.workspace_members 
FOR INSERT 
WITH CHECK (auth.uid() = user_id);

-- Fix workspaces policies to use the new functions
DROP POLICY IF EXISTS "Users can view workspaces they belong to" ON public.workspaces;
DROP POLICY IF EXISTS "Workspace admins can update workspaces" ON public.workspaces;

CREATE POLICY "Users can view workspaces they belong to" 
ON public.workspaces 
FOR SELECT 
USING (public.user_is_in_workspace(auth.uid(), id));

CREATE POLICY "Workspace admins can update workspaces" 
ON public.workspaces 
FOR UPDATE 
USING (public.user_is_workspace_admin(auth.uid(), id));

-- Fix tasks policies to use the new functions
DROP POLICY IF EXISTS "Users can view tasks in their workspaces" ON public.tasks;
DROP POLICY IF EXISTS "Users can update their assigned tasks in their workspaces" ON public.tasks;
DROP POLICY IF EXISTS "Workspace admins can manage all tasks in their workspace" ON public.tasks;

CREATE POLICY "Users can view tasks in their workspaces" 
ON public.tasks 
FOR SELECT 
USING (public.user_is_in_workspace(auth.uid(), workspace_id));

CREATE POLICY "Users can update their assigned tasks in their workspaces" 
ON public.tasks 
FOR UPDATE 
USING (
  auth.uid() = assigned_to AND
  public.user_is_in_workspace(auth.uid(), workspace_id)
);

CREATE POLICY "Workspace admins can manage all tasks in their workspace" 
ON public.tasks 
FOR ALL 
USING (public.user_is_workspace_admin(auth.uid(), workspace_id));

-- Fix user_roles policies to use the new functions  
DROP POLICY IF EXISTS "Users can view their roles in workspaces they belong to" ON public.user_roles;
DROP POLICY IF EXISTS "Workspace admins can manage user roles in their workspace" ON public.user_roles;

CREATE POLICY "Users can view their roles in workspaces they belong to" 
ON public.user_roles 
FOR SELECT 
USING (
  user_id = auth.uid() OR
  (workspace_id IS NOT NULL AND public.user_is_workspace_admin(auth.uid(), workspace_id))
);

CREATE POLICY "Workspace admins can manage user roles in their workspace" 
ON public.user_roles 
FOR ALL 
USING (
  workspace_id IS NULL OR 
  public.user_is_workspace_admin(auth.uid(), workspace_id)
);