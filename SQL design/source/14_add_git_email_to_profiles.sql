-- Add git_email field to profiles for matching commits by author email
-- GitLab API returns author_email but not author_username
-- This fixes incorrect commit attribution bug

ALTER TABLE profiles ADD COLUMN IF NOT EXISTS git_email VARCHAR;

COMMENT ON COLUMN profiles.git_email IS 'Email used in git commits for matching author attribution';
