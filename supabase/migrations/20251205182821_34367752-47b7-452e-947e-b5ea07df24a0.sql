-- Create ai_writer_settings table
CREATE TABLE public.ai_writer_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  days_period integer NOT NULL DEFAULT 7 CHECK (days_period IN (1, 3, 7)),
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

-- Enable RLS
ALTER TABLE public.ai_writer_settings ENABLE ROW LEVEL SECURITY;

-- RLS policies: only admins
CREATE POLICY "Admins can view ai_writer_settings" ON public.ai_writer_settings
  FOR SELECT USING (is_admin());

CREATE POLICY "Admins can update ai_writer_settings" ON public.ai_writer_settings
  FOR UPDATE USING (is_admin());

CREATE POLICY "Admins can insert ai_writer_settings" ON public.ai_writer_settings
  FOR INSERT WITH CHECK (is_admin());

-- Insert default settings (7 days, enabled)
INSERT INTO public.ai_writer_settings (days_period, enabled) VALUES (7, true);

-- Create function to update cron schedule
CREATE OR REPLACE FUNCTION public.update_ai_writer_cron(new_days integer, is_enabled boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  new_schedule text;
  anon_key text := 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImpscWtlYWdnYWJmdXF6c2thZHRvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NTYxMTQxOTgsImV4cCI6MjA3MTY5MDE5OH0.6IYu4aythlXVM_MLyG9TbdD8oSiSm2PuwJkI4y-i2TA';
BEGIN
  -- Determine schedule based on days
  CASE new_days
    WHEN 1 THEN new_schedule := '30 23 * * *';      -- daily at 23:30
    WHEN 3 THEN new_schedule := '30 23 */3 * *';    -- every 3 days at 23:30
    WHEN 7 THEN new_schedule := '30 23 */7 * *';    -- every 7 days at 23:30
    ELSE new_schedule := '30 23 */7 * *';
  END CASE;

  -- Unschedule existing job if exists
  BEGIN
    PERFORM cron.unschedule('ai-writer-scheduled-job');
  EXCEPTION WHEN OTHERS THEN
    -- Job doesn't exist, continue
  END;

  -- Schedule new job if enabled
  IF is_enabled THEN
    PERFORM cron.schedule(
      'ai-writer-scheduled-job',
      new_schedule,
      format($cmd$
        SELECT net.http_post(
          url := 'https://jlqkeaggabfuqzskadto.supabase.co/functions/v1/update-documentation',
          headers := '{"Content-Type": "application/json", "Authorization": "Bearer %s"}'::jsonb,
          body := '{"days": %s}'::jsonb
        ) AS request_id;
      $cmd$, anon_key, new_days)
    );
  END IF;
END;
$$;

-- Trigger to update cron when settings change
CREATE OR REPLACE FUNCTION public.on_ai_writer_settings_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.update_ai_writer_cron(NEW.days_period, NEW.enabled);
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER ai_writer_settings_update_trigger
BEFORE UPDATE ON public.ai_writer_settings
FOR EACH ROW
EXECUTE FUNCTION public.on_ai_writer_settings_update();

-- Initialize cron job with default settings (7 days, enabled)
SELECT public.update_ai_writer_cron(7, true);