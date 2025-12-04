-- Create table for logging documentation update runs
CREATE TABLE public.documentation_updates (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  run_date TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  files_processed INTEGER NOT NULL DEFAULT 0,
  files_success INTEGER NOT NULL DEFAULT 0,
  files_error INTEGER NOT NULL DEFAULT 0,
  details JSONB,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);

-- Enable RLS
ALTER TABLE public.documentation_updates ENABLE ROW LEVEL SECURITY;

-- Only admins can view documentation update logs
CREATE POLICY "Admins can view documentation updates" 
ON public.documentation_updates 
FOR SELECT 
USING (public.is_admin(auth.uid()));

-- Service role can insert (for edge functions)
CREATE POLICY "Service role can insert documentation updates" 
ON public.documentation_updates 
FOR INSERT 
WITH CHECK (true);

-- Create index for faster queries by date
CREATE INDEX idx_documentation_updates_run_date ON public.documentation_updates(run_date DESC);