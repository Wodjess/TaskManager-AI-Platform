-- Create cron job for Auto Time feature (estimate-commit-hours)
-- Runs daily at 23:00 UTC
SELECT cron.schedule(
  'auto-time-estimation-job',
  '0 23 * * *',
  $$
  SELECT net.http_post(
    url := 'https://jlqkeaggabfuqzskadto.supabase.co/functions/v1/estimate-commit-hours',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer REDACTED_SUPABASE_ANON_KEY'
    ),
    body := jsonb_build_object('date', CURRENT_DATE::text)
  ) AS request_id;
  $$
);