-- Drop the existing INSERT policy and create a simpler one
DROP POLICY IF EXISTS "Allow authenticated users to create workspaces" ON public.workspaces;

-- Create a simpler INSERT policy that allows any authenticated user to create workspaces
CREATE POLICY "Authenticated users can create workspaces" ON public.workspaces
FOR INSERT 
TO authenticated
WITH CHECK (true);