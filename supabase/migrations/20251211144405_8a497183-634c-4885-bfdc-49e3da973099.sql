-- Rename github_username to gitlab_username in profiles table
ALTER TABLE public.profiles RENAME COLUMN github_username TO gitlab_username;

-- Add comment explaining the format
COMMENT ON COLUMN public.profiles.gitlab_username IS 'GitLab username starting with @, e.g. @Vlad';