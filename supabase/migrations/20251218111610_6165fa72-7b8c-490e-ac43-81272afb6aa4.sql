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
  backend_url text := COALESCE(current_setting('app.backend_url', true), 'http://localhost:8000');
  backend_auth_token text := current_setting('app.backend_auth_token', true);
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
      url := backend_url || '/summarize-daily-work',
      headers := jsonb_strip_nulls(jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', CASE
          WHEN backend_auth_token IS NULL OR backend_auth_token = '' THEN NULL
          ELSE 'Bearer ' || backend_auth_token
        END
      )),
      body := jsonb_build_object(
        'force', true, 
        'date', CURRENT_DATE::text,
        'workspaceId', workspace_record.id::text
      )
    );
    PERFORM pg_sleep(0.1);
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
  backend_url text := COALESCE(current_setting('app.backend_url', true), 'http://localhost:8000');
  backend_auth_token text := current_setting('app.backend_auth_token', true);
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
      url := backend_url || '/estimate-commit-hours',
      headers := jsonb_strip_nulls(jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', CASE
          WHEN backend_auth_token IS NULL OR backend_auth_token = '' THEN NULL
          ELSE 'Bearer ' || backend_auth_token
        END
      )),
      body := jsonb_build_object(
        'date', CURRENT_DATE::text,
        'workspaceId', workspace_record.id::text
      )
    );
    PERFORM pg_sleep(0.1);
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
