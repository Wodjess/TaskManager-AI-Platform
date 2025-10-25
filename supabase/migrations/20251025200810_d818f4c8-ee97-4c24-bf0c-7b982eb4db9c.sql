-- Add branch column to tasks table
ALTER TABLE public.tasks
ADD COLUMN branch text;