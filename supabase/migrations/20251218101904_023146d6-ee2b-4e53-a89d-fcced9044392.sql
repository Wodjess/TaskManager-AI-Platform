-- Add workspace_id to documentation_queue table
ALTER TABLE public.documentation_queue 
ADD COLUMN IF NOT EXISTS workspace_id uuid REFERENCES public.workspaces(id) ON DELETE CASCADE;

-- Add workspace_id to documentation_updates table
ALTER TABLE public.documentation_updates 
ADD COLUMN IF NOT EXISTS workspace_id uuid REFERENCES public.workspaces(id) ON DELETE CASCADE;

-- Create indexes for better query performance
CREATE INDEX IF NOT EXISTS idx_documentation_queue_workspace_id ON public.documentation_queue(workspace_id);
CREATE INDEX IF NOT EXISTS idx_documentation_updates_workspace_id ON public.documentation_updates(workspace_id);

-- Migrate existing data to BrightMinds WorkSpace
UPDATE public.documentation_queue 
SET workspace_id = 'a0000000-0000-0000-0000-000000000001'
WHERE workspace_id IS NULL;

UPDATE public.documentation_updates 
SET workspace_id = 'a0000000-0000-0000-0000-000000000001'
WHERE workspace_id IS NULL;

-- Update RLS policies for documentation_queue to include workspace filtering
DROP POLICY IF EXISTS "Admins can view queue" ON public.documentation_queue;
CREATE POLICY "Workspace admins can view queue" 
ON public.documentation_queue 
FOR SELECT 
USING (
  is_super_admin(auth.uid()) 
  OR is_workspace_admin(auth.uid(), workspace_id)
);

-- Update RLS policies for documentation_updates to include workspace filtering
DROP POLICY IF EXISTS "Admins can view documentation updates" ON public.documentation_updates;
CREATE POLICY "Workspace admins can view documentation updates" 
ON public.documentation_updates 
FOR SELECT 
USING (
  is_super_admin(auth.uid()) 
  OR is_workspace_admin(auth.uid(), workspace_id)
);

-- Allow service role insert/update with workspace_id
DROP POLICY IF EXISTS "Service role can insert documentation updates" ON public.documentation_updates;
CREATE POLICY "Service role can insert documentation updates" 
ON public.documentation_updates 
FOR INSERT 
WITH CHECK (true);

CREATE POLICY "Service role can update documentation updates" 
ON public.documentation_updates 
FOR UPDATE 
USING (true);