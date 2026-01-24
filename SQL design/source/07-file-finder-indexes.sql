-- Migration: Add composite index for file_finder_jobs
-- Improves performance of check-active-file-finder queries

-- Composite index for faster active job lookups by task_id + status
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_file_finder_jobs_task_status 
ON file_finder_jobs(task_id, status);

-- Note: idx_file_finder_jobs_task_id (single column) already exists
-- The composite index covers both single-column and combined queries
