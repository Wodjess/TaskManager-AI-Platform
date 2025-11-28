-- Create verification_jobs table for background task tracking
CREATE TABLE public.verification_jobs (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  task_id uuid REFERENCES public.tasks(id) ON DELETE CASCADE,
  repo text NOT NULL,
  commit_sha text NOT NULL,
  task_description text NOT NULL,
  status text NOT NULL DEFAULT 'pending', -- pending, processing, completed, failed
  result jsonb,
  error_message text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  completed_at timestamp with time zone
);

-- Enable RLS
ALTER TABLE public.verification_jobs ENABLE ROW LEVEL SECURITY;

-- Users can view their own verification jobs
CREATE POLICY "Users can view their own verification jobs"
ON public.verification_jobs
FOR SELECT
USING (
  task_id IN (
    SELECT id FROM public.tasks 
    WHERE assigned_to = auth.uid() OR assigned_by = auth.uid()
  )
);

-- Users can create verification jobs for tasks they're involved with
CREATE POLICY "Users can create verification jobs"
ON public.verification_jobs
FOR INSERT
WITH CHECK (
  task_id IN (
    SELECT id FROM public.tasks 
    WHERE assigned_to = auth.uid() OR assigned_by = auth.uid()
  )
);

-- Service role can update verification jobs
CREATE POLICY "Service role can update verification jobs"
ON public.verification_jobs
FOR UPDATE
USING (true);

-- Create index for faster lookups
CREATE INDEX idx_verification_jobs_status ON public.verification_jobs(status);
CREATE INDEX idx_verification_jobs_task_id ON public.verification_jobs(task_id);

-- Create trigger to update updated_at
CREATE TRIGGER update_verification_jobs_updated_at
  BEFORE UPDATE ON public.verification_jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();