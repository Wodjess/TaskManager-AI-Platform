-- Add auto_time_enabled column to profiles
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS auto_time_enabled boolean NOT NULL DEFAULT false;

-- Add github_username column to profiles for matching commits
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS github_username text;