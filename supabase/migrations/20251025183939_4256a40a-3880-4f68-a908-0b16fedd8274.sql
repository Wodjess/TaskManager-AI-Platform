-- Add verification_history field to store all verification attempts
ALTER TABLE public.tasks
ADD COLUMN verification_history jsonb DEFAULT '[]'::jsonb;

COMMENT ON COLUMN public.tasks.verification_history IS 'Stores history of all code verification attempts with commits and AI responses';