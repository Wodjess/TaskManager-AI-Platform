-- Add github_repo and commit_sha fields to tasks table
ALTER TABLE public.tasks 
ADD COLUMN IF NOT EXISTS github_repo TEXT,
ADD COLUMN IF NOT EXISTS commit_sha TEXT,
ADD COLUMN IF NOT EXISTS code_review_passed BOOLEAN DEFAULT false;