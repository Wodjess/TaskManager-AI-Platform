-- Add DELETE policy for ai_writer_settings
CREATE POLICY "Workspace admins can delete ai_writer_settings"
ON public.ai_writer_settings
FOR DELETE
USING (is_super_admin(auth.uid()) OR is_workspace_admin(auth.uid(), workspace_id));

-- Add DELETE policy for daily_summaries
CREATE POLICY "Workspace admins can delete summaries"
ON public.daily_summaries
FOR DELETE
USING (is_super_admin(auth.uid()) OR is_workspace_admin(auth.uid(), workspace_id));

-- Add DELETE policy for ai_model_settings
CREATE POLICY "Workspace admins can delete model settings"
ON public.ai_model_settings
FOR DELETE
USING (is_super_admin(auth.uid()) OR is_workspace_admin(auth.uid(), workspace_id));

-- Add DELETE policy for documentation_updates
CREATE POLICY "Workspace admins can delete documentation_updates"
ON public.documentation_updates
FOR DELETE
USING (is_super_admin(auth.uid()) OR is_workspace_admin(auth.uid(), workspace_id));

-- Add DELETE policy for documentation_embeddings
CREATE POLICY "Workspace admins can delete documentation_embeddings"
ON public.documentation_embeddings
FOR DELETE
USING (is_super_admin(auth.uid()) OR is_workspace_admin(auth.uid(), workspace_id));

-- Add DELETE policy for token_usage_logs
CREATE POLICY "Workspace admins can delete token_usage_logs"
ON public.token_usage_logs
FOR DELETE
USING (is_super_admin(auth.uid()) OR is_workspace_admin(auth.uid(), workspace_id));