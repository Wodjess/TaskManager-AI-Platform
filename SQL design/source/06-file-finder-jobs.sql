-- Migration: Create file_finder_jobs table
-- This table stores background jobs for AI file finder agent

CREATE TABLE IF NOT EXISTS file_finder_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    workspace_id UUID NOT NULL,
    assignee_git_username VARCHAR(255) NOT NULL,
    task_description TEXT NOT NULL,
    status VARCHAR(50) NOT NULL DEFAULT 'pending',
    result JSONB,
    error_message TEXT,
    tool_log JSONB,
    agent_state JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ
);

-- Index for faster lookups by task
CREATE INDEX IF NOT EXISTS idx_file_finder_jobs_task_id ON file_finder_jobs(task_id);

-- Index for faster lookups by status
CREATE INDEX IF NOT EXISTS idx_file_finder_jobs_status ON file_finder_jobs(status);

-- Index for workspace isolation
CREATE INDEX IF NOT EXISTS idx_file_finder_jobs_workspace_id ON file_finder_jobs(workspace_id);

-- Enable Row Level Security
ALTER TABLE file_finder_jobs ENABLE ROW LEVEL SECURITY;

-- RLS Policy: workspace isolation
-- Users can only access jobs from their own workspace
CREATE POLICY file_finder_jobs_workspace_isolation ON file_finder_jobs
    FOR ALL
    USING (
        workspace_id IN (
            SELECT wm.workspace_id 
            FROM workspace_members wm 
            WHERE wm.user_id = (SELECT id FROM auth_credentials WHERE id = current_setting('app.current_user_id', true)::uuid)
        )
        OR 
        EXISTS (
            SELECT 1 FROM auth_credentials ac 
            WHERE ac.id = current_setting('app.current_user_id', true)::uuid 
            AND ac.is_super_admin = true
        )
    );

-- Add file_finder action to ai_model_settings if not exists
INSERT INTO ai_model_settings (
    action_key, 
    action_name, 
    model_name, 
    api_provider,
    api_endpoint
) VALUES (
    'file_finder',
    'Поиск файлов по ТЗ',
    'deepseek-chat',
    'deepseek',
    'https://api.deepseek.com/chat/completions'
) ON CONFLICT (action_key) WHERE workspace_id IS NULL DO NOTHING;
