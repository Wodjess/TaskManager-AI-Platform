-- Update all test runs that are still in 'running' status
-- These are likely interrupted tests that didn't complete properly
UPDATE test_runs
SET 
  status = 'completed',
  tests_passed = false,
  summary = COALESCE(summary, 'Тестирование было прервано'),
  ended_at = COALESCE(ended_at, updated_at)
WHERE status = 'running';