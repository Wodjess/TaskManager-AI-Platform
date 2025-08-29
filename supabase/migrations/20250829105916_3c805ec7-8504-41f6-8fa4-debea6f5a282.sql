-- Fix profiles access policies to prevent "Failed to fetch" errors

-- Drop existing restrictive profile policies
DROP POLICY IF EXISTS "Users can view all profiles" ON public.profiles;

-- Create a more permissive policy for profile viewing
-- Users should be able to see profiles of people in their workspaces
CREATE POLICY "Users can view profiles in their workspaces" 
ON public.profiles 
FOR SELECT 
USING (
  -- Users can always see their own profile
  auth.uid() = user_id 
  OR 
  -- Users can see profiles of people in the same workspace
  EXISTS (
    SELECT 1 FROM public.workspace_members wm1
    JOIN public.workspace_members wm2 ON wm1.workspace_id = wm2.workspace_id
    WHERE wm1.user_id = auth.uid() 
    AND wm2.user_id = profiles.user_id
  )
);