-- Create cron job for Auto Time feature (estimate-commit-hours)
-- Runs daily at 23:00 UTC
SELECT cron.schedule(
  'auto-time-estimation-job',
  '0 23 * * *',
  $$
  SELECT net.http_post(
    url := COALESCE(current_setting('app.backend_url', true), 'http://localhost:8000') || '/estimate-commit-hours',
    headers := jsonb_strip_nulls(jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', CASE
        WHEN current_setting('app.backend_auth_token', true) IS NULL
          OR current_setting('app.backend_auth_token', true) = '' THEN NULL
        ELSE 'Bearer ' || current_setting('app.backend_auth_token', true)
      END
    )),
    body := jsonb_build_object('date', CURRENT_DATE::text)
  ) AS request_id;
  $$
);
