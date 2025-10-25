-- Add columns to tasks table to store AI reasoning and full verification data
ALTER TABLE tasks 
ADD COLUMN IF NOT EXISTS ai_reasoning_summary jsonb,
ADD COLUMN IF NOT EXISTS ai_verification_context text,
ADD COLUMN IF NOT EXISTS ai_full_response jsonb;