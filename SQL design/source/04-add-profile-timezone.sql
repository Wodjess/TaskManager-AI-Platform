-- Add timezone column to profiles table
-- Default to Europe/Moscow for existing users

ALTER TABLE public.profiles 
ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'Europe/Moscow';

COMMENT ON COLUMN public.profiles.timezone IS 'IANA timezone identifier (e.g., Europe/Moscow, America/New_York)';
