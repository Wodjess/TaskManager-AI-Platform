-- Migration: Add agent_state column to file_finder_jobs

ALTER TABLE file_finder_jobs
ADD COLUMN IF NOT EXISTS agent_state JSONB;
