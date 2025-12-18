-- Drop chat-related tables
DROP TABLE IF EXISTS call_signals CASCADE;
DROP TABLE IF EXISTS chat_messages CASCADE;
DROP TABLE IF EXISTS group_call_signals CASCADE;
DROP TABLE IF EXISTS group_call_participants CASCADE;
DROP TABLE IF EXISTS group_calls CASCADE;
DROP TABLE IF EXISTS private_messages CASCADE;

-- Drop test-related tables
DROP TABLE IF EXISTS test_run_messages CASCADE;
DROP TABLE IF EXISTS test_runs CASCADE;
DROP TABLE IF EXISTS test_prompts CASCADE;

-- Fix RLS policies for daily_summaries
DROP POLICY IF EXISTS "Service role can insert summaries" ON daily_summaries;
DROP POLICY IF EXISTS "Service role can update summaries" ON daily_summaries;

CREATE POLICY "Workspace admins can insert summaries" ON daily_summaries
FOR INSERT WITH CHECK (
  is_super_admin(auth.uid()) OR 
  is_workspace_admin(auth.uid(), workspace_id)
);

CREATE POLICY "Workspace admins can update summaries" ON daily_summaries
FOR UPDATE USING (
  is_super_admin(auth.uid()) OR 
  is_workspace_admin(auth.uid(), workspace_id)
);

-- Fix RLS policies for documentation_updates
DROP POLICY IF EXISTS "Service role can insert documentation updates" ON documentation_updates;
DROP POLICY IF EXISTS "Service role can update documentation updates" ON documentation_updates;

CREATE POLICY "Workspace admins can insert documentation_updates" ON documentation_updates
FOR INSERT WITH CHECK (
  is_super_admin(auth.uid()) OR 
  is_workspace_admin(auth.uid(), workspace_id)
);

CREATE POLICY "Workspace admins can update documentation_updates" ON documentation_updates
FOR UPDATE USING (
  is_super_admin(auth.uid()) OR 
  is_workspace_admin(auth.uid(), workspace_id)
);