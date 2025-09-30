-- Enable pg_cron extension if not already enabled
CREATE EXTENSION IF NOT EXISTS pg_cron;

-- Schedule monthly safety score increment (runs on the 1st of every month at 00:00)
SELECT cron.schedule(
  'increment-monthly-safety-scores',
  '0 0 1 * *',
  $$SELECT increment_monthly_safety_scores();$$
);