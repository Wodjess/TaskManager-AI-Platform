-- Unschedule old cron jobs that don't pass workspaceId
SELECT cron.unschedule('daily-work-summary-job');
SELECT cron.unschedule('auto-time-estimation-job');

-- Create function to run daily work summary for all workspaces
CREATE OR REPLACE FUNCTION public.run_daily_summary_all_workspaces()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  workspace_record RECORD;
  anon_key text := 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImpscWtlYWdnYWJmdXF6c2thZHRvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NTYxMTQxOTgsImV4cCI6MjA3MTY5MDE5OH0.6IYu4aythlXVM_MLyG9TbdD8oSiSm2PuwJkI4y-i2TA';
BEGIN
  -- Iterate through all active workspaces that have Git credentials configured
  FOR workspace_record IN 
    SELECT w.id 
    FROM workspaces w
    WHERE w.is_active = true
    AND EXISTS (
      SELECT 1 FROM workspace_secrets ws 
      WHERE ws.workspace_id = w.id 
      AND ws.secret_key IN ('GITLAB_TOKEN', 'GITHUB_TOKEN')
    )
  LOOP
    -- Call Edge Function with workspaceId
    PERFORM net.http_post(
      url := 'https://jlqkeaggabfuqzskadto.supabase.co/functions/v1/summarize-daily-work',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || anon_key
      ),
      body := jsonb_build_object(
        'force', true, 
        'date', CURRENT_DATE::text,
        'workspaceId', workspace_record.id::text
      )
    );
  END LOOP;
END;
$function$;

-- Create function to run auto time estimation for all workspaces
CREATE OR REPLACE FUNCTION public.run_auto_time_all_workspaces()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  workspace_record RECORD;
  anon_key text := 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImpscWtlYWdnYWJmdXF6c2thZHRvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NTYxMTQxOTgsImV4cCI6MjA3MTY5MDE5OH0.6IYu4aythlXVM_MLyG9TbdD8oSiSm2PuwJkI4y-i2TA';
BEGIN
  -- Iterate through all active workspaces that have Git credentials configured
  FOR workspace_record IN 
    SELECT w.id 
    FROM workspaces w
    WHERE w.is_active = true
    AND EXISTS (
      SELECT 1 FROM workspace_secrets ws 
      WHERE ws.workspace_id = w.id 
      AND ws.secret_key IN ('GITLAB_TOKEN', 'GITHUB_TOKEN')
    )
  LOOP
    -- Call Edge Function with workspaceId
    PERFORM net.http_post(
      url := 'https://jlqkeaggabfuqzskadto.supabase.co/functions/v1/estimate-commit-hours',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || anon_key
      ),
      body := jsonb_build_object(
        'date', CURRENT_DATE::text,
        'workspaceId', workspace_record.id::text
      )
    );
  END LOOP;
END;
$function$;

-- Schedule new cron jobs that use the workspace-iterating functions
SELECT cron.schedule(
  'daily-work-summary-all-workspaces',
  '30 23 * * *',
  $$SELECT public.run_daily_summary_all_workspaces();$$
);

SELECT cron.schedule(
  'auto-time-estimation-all-workspaces',
  '0 23 * * *',
  $$SELECT public.run_auto_time_all_workspaces();$$
);