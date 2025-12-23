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
      'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImpscWtlYWdnYWJmdXF6c2thZHRvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NTYxMTQxOTgsImV4cCI6MjA3MTY5MDE5OH0.6IYu4aythlXVM_MLyG9TbdD8oSiSm2PuwJkI4y-i2TA'
    ),
    body := jsonb_build_object('date', CURRENT_DATE::text)
  ) AS request_id;
  $$
);