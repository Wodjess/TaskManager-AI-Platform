-- Add workspace_id to ai_writer_settings
ALTER TABLE public.ai_writer_settings ADD COLUMN IF NOT EXISTS workspace_id uuid REFERENCES workspaces(id);

-- Create unique constraint per workspace
ALTER TABLE public.ai_writer_settings 
DROP CONSTRAINT IF EXISTS ai_writer_settings_workspace_key;
ALTER TABLE public.ai_writer_settings 
ADD CONSTRAINT ai_writer_settings_workspace_key UNIQUE (workspace_id);

-- Update RLS policies for ai_writer_settings to be workspace-aware
DROP POLICY IF EXISTS "Admins can insert ai_writer_settings" ON public.ai_writer_settings;
DROP POLICY IF EXISTS "Admins can update ai_writer_settings" ON public.ai_writer_settings;
DROP POLICY IF EXISTS "Admins can view ai_writer_settings" ON public.ai_writer_settings;

CREATE POLICY "Workspace admins can view ai_writer_settings"
ON public.ai_writer_settings FOR SELECT
USING (is_super_admin(auth.uid()) OR is_workspace_admin(auth.uid(), workspace_id));

CREATE POLICY "Workspace admins can insert ai_writer_settings"
ON public.ai_writer_settings FOR INSERT
WITH CHECK (is_super_admin(auth.uid()) OR is_workspace_admin(auth.uid(), workspace_id));

CREATE POLICY "Workspace admins can update ai_writer_settings"
ON public.ai_writer_settings FOR UPDATE
USING (is_super_admin(auth.uid()) OR is_workspace_admin(auth.uid(), workspace_id));

-- Assign existing settings to BrightMinds workspace
UPDATE public.ai_writer_settings 
SET workspace_id = 'a0000000-0000-0000-0000-000000000001'
WHERE workspace_id IS NULL;