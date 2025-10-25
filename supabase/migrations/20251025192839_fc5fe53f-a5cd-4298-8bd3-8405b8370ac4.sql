-- Create table for automated test runs
CREATE TABLE IF NOT EXISTS public.test_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  task_id UUID,
  repo TEXT NOT NULL,
  branch TEXT,
  commit_sha TEXT,
  startup_commands TEXT[] DEFAULT '{}',
  changed_files TEXT[] DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'running', -- running | completed | failed
  tests_passed BOOLEAN,
  total_commands INTEGER DEFAULT 0,
  summary TEXT,
  execution_log TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  CONSTRAINT fk_task FOREIGN KEY (task_id) REFERENCES public.tasks(id) ON DELETE SET NULL
);

-- Enable RLS
ALTER TABLE public.test_runs ENABLE ROW LEVEL SECURITY;

-- Policies
CREATE POLICY "Users can view their own test runs or admins can view all"
ON public.test_runs FOR SELECT
USING (auth.uid() = user_id OR is_admin());

CREATE POLICY "Users can insert their own test runs"
ON public.test_runs FOR INSERT
WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can update their own test runs or admins can update all"
ON public.test_runs FOR UPDATE
USING (auth.uid() = user_id OR is_admin());

CREATE POLICY "Admins can delete test runs"
ON public.test_runs FOR DELETE
USING (is_admin());

-- Trigger to keep updated_at in sync
CREATE TRIGGER update_test_runs_updated_at
BEFORE UPDATE ON public.test_runs
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_test_runs_user_id ON public.test_runs(user_id);
CREATE INDEX IF NOT EXISTS idx_test_runs_task_id ON public.test_runs(task_id);
CREATE INDEX IF NOT EXISTS idx_test_runs_created_at ON public.test_runs(created_at DESC);

-- Create table for run messages
CREATE TABLE IF NOT EXISTS public.test_run_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL REFERENCES public.test_runs(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  role TEXT NOT NULL, -- system | assistant | tool
  content TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Enable RLS
ALTER TABLE public.test_run_messages ENABLE ROW LEVEL SECURITY;

-- Policies
CREATE POLICY "Users/admins can view messages for their runs"
ON public.test_run_messages FOR SELECT
USING (
  is_admin() OR EXISTS (
    SELECT 1 FROM public.test_runs tr
    WHERE tr.id = run_id AND tr.user_id = auth.uid()
  )
);

CREATE POLICY "Users can insert messages for their runs"
ON public.test_run_messages FOR INSERT
WITH CHECK (
  EXISTS (
    SELECT 1 FROM public.test_runs tr
    WHERE tr.id = run_id AND tr.user_id = auth.uid()
  )
);

-- Helpful indexes
CREATE INDEX IF NOT EXISTS idx_test_run_messages_run_id ON public.test_run_messages(run_id);
CREATE INDEX IF NOT EXISTS idx_test_run_messages_created_at ON public.test_run_messages(created_at);
