-- Migration: Add started_at and estimate_on_completion to tasks
-- Purpose: Track when task moved to in_progress and enable commit-based time estimation

ALTER TABLE public.tasks
ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ,
ADD COLUMN IF NOT EXISTS estimate_on_completion BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN public.tasks.started_at IS 
  'Timestamp when task was moved to in_progress status';
COMMENT ON COLUMN public.tasks.estimate_on_completion IS 
  'If true, estimate hours from commits after task completion';

-- Create index for querying tasks by started_at
CREATE INDEX IF NOT EXISTS idx_tasks_started_at 
ON public.tasks (started_at) 
WHERE started_at IS NOT NULL;
