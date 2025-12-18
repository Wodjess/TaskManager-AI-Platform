-- Add workspace_id column to kpi_settings
ALTER TABLE public.kpi_settings 
ADD COLUMN workspace_id uuid REFERENCES public.workspaces(id) ON DELETE CASCADE;

-- Update existing records to use the legacy workspace
UPDATE public.kpi_settings 
SET workspace_id = 'a0000000-0000-0000-0000-000000000001'
WHERE workspace_id IS NULL;

-- Make workspace_id NOT NULL after migration
ALTER TABLE public.kpi_settings 
ALTER COLUMN workspace_id SET NOT NULL;

-- Add unique constraint per workspace
ALTER TABLE public.kpi_settings 
ADD CONSTRAINT kpi_settings_workspace_id_unique UNIQUE (workspace_id);

-- Drop old RLS policies
DROP POLICY IF EXISTS "Admins can delete kpi settings" ON public.kpi_settings;
DROP POLICY IF EXISTS "Admins can insert kpi settings" ON public.kpi_settings;
DROP POLICY IF EXISTS "Admins can update kpi settings" ON public.kpi_settings;
DROP POLICY IF EXISTS "Admins can view kpi settings" ON public.kpi_settings;

-- Create new workspace-isolated RLS policies
CREATE POLICY "Workspace admins can view kpi settings"
ON public.kpi_settings
FOR SELECT
USING (is_super_admin(auth.uid()) OR is_workspace_admin(auth.uid(), workspace_id));

CREATE POLICY "Workspace admins can insert kpi settings"
ON public.kpi_settings
FOR INSERT
WITH CHECK (is_super_admin(auth.uid()) OR is_workspace_admin(auth.uid(), workspace_id));

CREATE POLICY "Workspace admins can update kpi settings"
ON public.kpi_settings
FOR UPDATE
USING (is_super_admin(auth.uid()) OR is_workspace_admin(auth.uid(), workspace_id));

CREATE POLICY "Workspace admins can delete kpi settings"
ON public.kpi_settings
FOR DELETE
USING (is_super_admin(auth.uid()) OR is_workspace_admin(auth.uid(), workspace_id));

-- Update get_hours_multiplier function to accept workspace_id parameter
CREATE OR REPLACE FUNCTION public.get_hours_multiplier(_workspace_id uuid DEFAULT NULL)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT hours_multiplier FROM public.kpi_settings WHERE workspace_id = _workspace_id LIMIT 1),
    1
  )
$$;