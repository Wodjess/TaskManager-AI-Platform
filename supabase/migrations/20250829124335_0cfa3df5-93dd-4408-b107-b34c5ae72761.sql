-- Add INSERT policy for tasks so users can create tasks in their workspaces
CREATE POLICY "Users can create tasks in their workspaces" 
ON public.tasks 
FOR INSERT 
WITH CHECK (user_is_in_workspace(auth.uid(), workspace_id));

-- Fix workspace creation by ensuring the policy works correctly
DROP POLICY IF EXISTS "Simple workspace creation" ON public.workspaces;

CREATE POLICY "Authenticated users can create workspaces" 
ON public.workspaces 
FOR INSERT 
TO authenticated
WITH CHECK (auth.uid() = created_by);