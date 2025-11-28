-- Fix overly permissive RLS policies for profiles table
-- Drop the policy that allows all authenticated users to see all profiles
DROP POLICY IF EXISTS "Users can view all profiles" ON public.profiles;

-- Create a policy that allows users to view only their own profile
CREATE POLICY "Users can view own profile" ON public.profiles
FOR SELECT
USING (auth.uid() = user_id);

-- Create a policy that allows admins to view all profiles
CREATE POLICY "Admins can view all profiles" ON public.profiles
FOR SELECT
USING (is_admin(auth.uid()));

-- Fix overly permissive RLS policies for tasks table
-- Drop the policy that allows all authenticated users to see all tasks
DROP POLICY IF EXISTS "Users can view all tasks" ON public.tasks;

-- Create a policy that allows users to view tasks they're involved with
CREATE POLICY "Users can view assigned tasks" ON public.tasks
FOR SELECT
USING (auth.uid() = assigned_to OR auth.uid() = assigned_by);

-- Create a policy that allows admins to view all tasks
CREATE POLICY "Admins can view all tasks" ON public.tasks
FOR SELECT
USING (is_admin(auth.uid()));