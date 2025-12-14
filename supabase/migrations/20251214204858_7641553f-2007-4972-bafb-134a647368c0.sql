-- Add api_provider column to ai_model_settings
ALTER TABLE public.ai_model_settings 
ADD COLUMN IF NOT EXISTS api_provider text NOT NULL DEFAULT 'openai';

-- Update existing records to set proper providers and endpoints
UPDATE public.ai_model_settings SET api_provider = 'openai' WHERE api_provider IS NULL OR api_provider = '';

-- Add comment for documentation
COMMENT ON COLUMN public.ai_model_settings.api_provider IS 'API provider: openai or deepseek';