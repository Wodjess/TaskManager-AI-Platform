-- Create table to store model configurations that admins can change
CREATE TABLE public.ai_model_settings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    action_key text NOT NULL UNIQUE,
    action_name text NOT NULL,
    model_name text NOT NULL,
    api_endpoint text NOT NULL DEFAULT 'https://api.openai.com/v1/chat/completions',
    created_at timestamp with time zone NOT NULL DEFAULT now(),
    updated_at timestamp with time zone NOT NULL DEFAULT now()
);

-- Create table to track token usage
CREATE TABLE public.token_usage_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    action_key text NOT NULL,
    model_name text NOT NULL,
    prompt_tokens integer DEFAULT 0,
    completion_tokens integer DEFAULT 0,
    total_tokens integer DEFAULT 0,
    created_at timestamp with time zone NOT NULL DEFAULT now()
);

-- Enable RLS
ALTER TABLE public.ai_model_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.token_usage_logs ENABLE ROW LEVEL SECURITY;

-- Policies for ai_model_settings (admin only)
CREATE POLICY "Admins can view model settings" ON public.ai_model_settings
    FOR SELECT USING (is_admin());

CREATE POLICY "Admins can update model settings" ON public.ai_model_settings
    FOR UPDATE USING (is_admin());

CREATE POLICY "Admins can insert model settings" ON public.ai_model_settings
    FOR INSERT WITH CHECK (is_admin());

-- Policies for token_usage_logs
CREATE POLICY "Admins can view token usage" ON public.token_usage_logs
    FOR SELECT USING (is_admin());

CREATE POLICY "Service role can insert token usage" ON public.token_usage_logs
    FOR INSERT WITH CHECK (true);

-- Insert default model configurations based on current usage
INSERT INTO public.ai_model_settings (action_key, action_name, model_name, api_endpoint) VALUES
    ('task_verification', 'Верификация задачи', 'gpt-5.1-codex-max', 'https://api.openai.com/v1/responses'),
    ('continue_verification', 'Продолжение верификации', 'gpt-5-codex', 'https://api.openai.com/v1/responses'),
    ('task_hours_estimation', 'Оценка часов задачи', 'gpt-5-2025-08-07', 'https://api.openai.com/v1/chat/completions'),
    ('commit_hours_estimation', 'Оценка часов по коммитам', 'gpt-5.1-codex-max', 'https://api.openai.com/v1/responses'),
    ('daily_work_summary', 'Суммаризация работы за день', 'gpt-4o-mini', 'https://api.openai.com/v1/chat/completions'),
    ('commits_chat', 'Чат о коммитах', 'gpt-5-mini', 'https://api.openai.com/v1/chat/completions'),
    ('documentation_generation', 'Генерация документации', 'gpt-5.1-codex-max', 'https://api.openai.com/v1/responses'),
    ('documentation_chat', 'Чат по документации', 'gpt-5.1-codex-max', 'https://api.openai.com/v1/responses'),
    ('documentation_query_expansion', 'Расширение запроса документации', 'gpt-5-mini-2025-08-07', 'https://api.openai.com/v1/chat/completions'),
    ('tasks_knowledge_chat', 'Чат по задачам', 'gpt-5.1-codex-max', 'https://api.openai.com/v1/responses'),
    ('automated_tests', 'Автоматизированные тесты', 'gpt-5-codex', 'https://api.openai.com/v1/responses'),
    ('automated_tests_lovable', 'Автоматизированные тесты (Lovable)', 'openai/gpt-5-mini', 'https://ai.gateway.lovable.dev/v1/chat/completions'),
    ('code_verification', 'Проверка кода', 'gpt-5.1-codex-max', 'https://api.openai.com/v1/responses');

-- Create trigger for updated_at
CREATE TRIGGER update_ai_model_settings_updated_at
    BEFORE UPDATE ON public.ai_model_settings
    FOR EACH ROW
    EXECUTE FUNCTION public.update_updated_at_column();