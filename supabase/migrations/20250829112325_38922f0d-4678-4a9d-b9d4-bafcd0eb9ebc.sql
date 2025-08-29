-- Fix workspace creation RLS policy
DROP POLICY IF EXISTS "Users can create workspaces" ON public.workspaces;

-- Create a more robust policy for workspace creation
CREATE POLICY "Users can create workspaces" ON public.workspaces
FOR INSERT 
WITH CHECK (
  auth.uid() IS NOT NULL AND 
  auth.uid() = created_by
);