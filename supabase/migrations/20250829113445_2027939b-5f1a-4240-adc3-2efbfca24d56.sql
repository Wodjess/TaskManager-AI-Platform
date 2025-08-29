-- Add DELETE policy for workspaces
CREATE POLICY "Workspace admins can delete workspaces" ON public.workspaces
FOR DELETE 
TO authenticated
USING (user_is_workspace_admin(auth.uid(), id));