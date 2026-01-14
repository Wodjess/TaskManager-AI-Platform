-- Add last_run_at column to ai_writer_settings for tracking scheduler runs
ALTER TABLE public.ai_writer_settings
ADD COLUMN IF NOT EXISTS last_run_at TIMESTAMPTZ DEFAULT NULL;

COMMENT ON COLUMN public.ai_writer_settings.last_run_at IS 
  'Timestamp of last successful AI Writer run for this workspace';
