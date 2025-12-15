-- Delete duplicate daily_work_summary entry (keep one)
DELETE FROM ai_model_settings 
WHERE action_key = 'daily_work_summary' 
AND id != (SELECT id FROM ai_model_settings WHERE action_key = 'daily_work_summary' ORDER BY created_at LIMIT 1);

-- Fix documentation_chat api_endpoint (remove /v1/ from URL)
UPDATE ai_model_settings 
SET api_endpoint = 'https://api.deepseek.com/chat/completions'
WHERE action_key = 'documentation_chat' 
AND api_endpoint = 'https://api.deepseek.com/v1/chat/completions';