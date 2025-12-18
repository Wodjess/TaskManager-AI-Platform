-- Add workspace_id to token_usage_logs for workspace isolation
ALTER TABLE public.token_usage_logs 
ADD COLUMN workspace_id uuid REFERENCES public.workspaces(id);

-- Create index for faster queries
CREATE INDEX idx_token_usage_logs_workspace_id ON public.token_usage_logs(workspace_id);

-- Update RLS policy to filter by workspace for admins
DROP POLICY IF EXISTS "Admins can view token usage" ON public.token_usage_logs;

CREATE POLICY "Workspace admins can view token usage"
ON public.token_usage_logs
FOR SELECT
USING (
  is_super_admin(auth.uid()) 
  OR is_workspace_admin(auth.uid(), workspace_id)
);