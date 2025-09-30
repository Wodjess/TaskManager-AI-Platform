-- Add salary column to profiles table
ALTER TABLE public.profiles
ADD COLUMN salary numeric DEFAULT 0;

COMMENT ON COLUMN public.profiles.salary IS 'Monthly salary in currency units';