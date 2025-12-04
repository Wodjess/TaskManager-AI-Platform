-- Create documentation_queue table for processing files one by one
CREATE TABLE public.documentation_queue (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  job_id uuid NOT NULL,
  file_path text NOT NULL,
  file_content text,
  repo_name text NOT NULL,
  branch_name text NOT NULL,
  commit_sha text,
  status text NOT NULL DEFAULT 'pending',
  error_message text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  started_at timestamp with time zone,
  completed_at timestamp with time zone
);

-- Enable RLS
ALTER TABLE public.documentation_queue ENABLE ROW LEVEL SECURITY;

-- Policies for queue table
CREATE POLICY "Service role can manage queue"
ON public.documentation_queue
FOR ALL
USING (true)
WITH CHECK (true);

CREATE POLICY "Admins can view queue"
ON public.documentation_queue
FOR SELECT
USING (is_admin(auth.uid()));

-- Add index for efficient queue processing
CREATE INDEX idx_documentation_queue_status ON public.documentation_queue(status);
CREATE INDEX idx_documentation_queue_job_id ON public.documentation_queue(job_id);

-- Add status column to documentation_updates to track overall job status
ALTER TABLE public.documentation_updates ADD COLUMN IF NOT EXISTS status text DEFAULT 'pending';
ALTER TABLE public.documentation_updates ADD COLUMN IF NOT EXISTS total_files integer DEFAULT 0;
ALTER TABLE public.documentation_updates ADD COLUMN IF NOT EXISTS current_file text;