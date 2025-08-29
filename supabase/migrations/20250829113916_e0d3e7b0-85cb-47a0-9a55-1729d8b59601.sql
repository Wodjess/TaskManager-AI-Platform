-- Re-enable RLS and create a working policy
ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;

-- Drop all existing policies
DROP POLICY IF EXISTS "Authenticated users can create workspaces" ON public.workspaces;
DROP POLICY IF EXISTS "Users can view workspaces they belong to" ON public.workspaces;
DROP POLICY IF EXISTS "Workspace admins can update workspaces" ON public.workspaces;
DROP POLICY IF EXISTS "Workspace admins can delete workspaces" ON public.workspaces;

-- Create new working policies
CREATE POLICY "Allow authenticated users to create workspaces" ON public.workspaces
FOR INSERT 
TO authenticated
WITH CHECK (auth.uid() IS NOT NULL);

CREATE POLICY "Users can view workspaces they belong to" ON public.workspaces
FOR SELECT 
TO authenticated
USING (user_is_in_workspace(auth.uid(), id));

CREATE POLICY "Workspace admins can update workspaces" ON public.workspaces
FOR UPDATE 
TO authenticated
USING (user_is_workspace_admin(auth.uid(), id));

CREATE POLICY "Workspace admins can delete workspaces" ON public.workspaces
FOR DELETE 
TO authenticated
USING (user_is_workspace_admin(auth.uid(), id));