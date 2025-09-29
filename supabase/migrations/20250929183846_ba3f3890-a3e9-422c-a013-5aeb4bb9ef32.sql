-- Add estimated_hours column to tasks table
ALTER TABLE public.tasks
ADD COLUMN estimated_hours numeric;

COMMENT ON COLUMN public.tasks.estimated_hours IS 'AI-estimated hours to complete the task';
