-- Drop the old unique constraint on action_key only
ALTER TABLE public.ai_model_settings DROP CONSTRAINT IF EXISTS ai_model_settings_action_key_key;

-- Create new unique constraint on (action_key, workspace_id)
ALTER TABLE public.ai_model_settings ADD CONSTRAINT ai_model_settings_action_key_workspace_unique UNIQUE (action_key, workspace_id);