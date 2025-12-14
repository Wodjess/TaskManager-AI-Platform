-- Add missing action records with deepseek as an option
INSERT INTO public.ai_model_settings (action_key, action_name, model_name, api_endpoint, api_provider)
VALUES 
  ('documentation_chat', 'RAG чат по документации', 'gpt-5.1-codex-max', 'https://api.openai.com/v1/responses', 'openai'),
  ('daily_summary', 'Ежедневная суммаризация', 'gpt-4o-mini', 'https://api.openai.com/v1/chat/completions', 'openai')
ON CONFLICT (action_key) DO NOTHING;