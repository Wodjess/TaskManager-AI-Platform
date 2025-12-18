-- Fix RLS policies for workspace isolation

-- 1. Fix daily_summaries RLS policy to use workspace admin check
DROP POLICY IF EXISTS "Admins can view daily summaries" ON daily_summaries;

CREATE POLICY "Workspace admins can view daily summaries"
ON daily_summaries FOR SELECT
USING (
  is_super_admin(auth.uid()) OR
  is_workspace_admin(auth.uid(), workspace_id)
);

-- 2. Fix profiles RLS policy to filter by workspace membership
-- First drop the overly permissive admin policy
DROP POLICY IF EXISTS "Admins can view all profiles" ON profiles;

-- Create a policy that allows workspace admins to see only profiles of users in their workspace
CREATE POLICY "Workspace admins can view workspace profiles"
ON profiles FOR SELECT
USING (
  is_super_admin(auth.uid()) OR
  auth.uid() = user_id OR
  EXISTS (
    SELECT 1 FROM workspace_members wm1
    JOIN workspace_members wm2 ON wm1.workspace_id = wm2.workspace_id
    WHERE wm1.user_id = auth.uid()
    AND wm2.user_id = profiles.user_id
    AND wm1.role IN ('workspace_admin', 'admin')
  )
);

-- Also fix profiles update policy for workspace admins
DROP POLICY IF EXISTS "Admins can update any profile" ON profiles;

CREATE POLICY "Workspace admins can update workspace profiles"
ON profiles FOR UPDATE
USING (
  is_super_admin(auth.uid()) OR
  EXISTS (
    SELECT 1 FROM workspace_members wm1
    JOIN workspace_members wm2 ON wm1.workspace_id = wm2.workspace_id
    WHERE wm1.user_id = auth.uid()
    AND wm2.user_id = profiles.user_id
    AND wm1.role IN ('workspace_admin', 'admin')
  )
);