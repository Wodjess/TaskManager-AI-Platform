-- Drop the INSERT policy and create a simpler one
DROP POLICY IF EXISTS "Allow authenticated users to create workspaces" ON public.workspaces;

-- Create a very simple policy that just allows authenticated users to insert
CREATE POLICY "Simple workspace creation" ON public.workspaces
FOR INSERT 
TO authenticated
WITH CHECK (true);