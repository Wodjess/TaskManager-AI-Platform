-- Drop the old unique constraint on date only
ALTER TABLE public.daily_summaries DROP CONSTRAINT IF EXISTS daily_summaries_date_key;

-- Add new unique constraint on date + workspace_id
ALTER TABLE public.daily_summaries ADD CONSTRAINT daily_summaries_date_workspace_key UNIQUE (date, workspace_id);