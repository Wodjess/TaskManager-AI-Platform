-- Migration: Add attachments column to tasks table
-- Stores metadata for files attached to tasks (uploaded to Git repository)

ALTER TABLE public.tasks
ADD COLUMN IF NOT EXISTS attachments JSONB DEFAULT '[]'::jsonb;

COMMENT ON COLUMN public.tasks.attachments IS 
  'Array of file attachment metadata: [{filename, path, size, uploaded_at, commit_sha, repo}]';

-- Example structure:
-- [
--   {
--     "filename": "document.pdf",
--     "path": "task-attachments/{task_id}/document.pdf",
--     "size": 102400,
--     "uploaded_at": "2026-02-01T10:00:00Z",
--     "commit_sha": "abc123...",
--     "repo": "owner/uploaded-files"
--   }
-- ]
