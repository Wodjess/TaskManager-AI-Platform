-- Create daily_summaries table for caching
CREATE TABLE public.daily_summaries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  date DATE NOT NULL UNIQUE,
  summary_data JSONB NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- Enable RLS
ALTER TABLE public.daily_summaries ENABLE ROW LEVEL SECURITY;

-- Admins can view daily summaries
CREATE POLICY "Admins can view daily summaries"
  ON public.daily_summaries FOR SELECT
  USING (is_admin());

-- Service role can insert/update (for Edge Functions)
CREATE POLICY "Service role can insert summaries"
  ON public.daily_summaries FOR INSERT
  WITH CHECK (true);

CREATE POLICY "Service role can update summaries"
  ON public.daily_summaries FOR UPDATE
  USING (true);

-- Trigger to update updated_at
CREATE TRIGGER update_daily_summaries_updated_at
  BEFORE UPDATE ON public.daily_summaries
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();