-- Add columns to track AI verification attempts
ALTER TABLE public.tasks 
ADD COLUMN last_ai_verification_at timestamp with time zone,
ADD COLUMN last_ai_verification_by uuid REFERENCES auth.users(id);