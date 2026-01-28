-- File upload jobs table for tracking file upload verification requests

CREATE TABLE IF NOT EXISTS file_upload_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    status VARCHAR(50) DEFAULT 'pending',
    result JSONB,
    error_message TEXT,
    files_metadata JSONB,
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now(),
    completed_at TIMESTAMPTZ
);

ALTER TABLE file_upload_jobs ENABLE ROW LEVEL SECURITY;

-- Policy: workspace members can access their own workspace's jobs
CREATE POLICY file_upload_jobs_workspace_isolation ON file_upload_jobs
    FOR ALL
    USING (
        workspace_id IN (
            SELECT wm.workspace_id 
            FROM workspace_members wm 
            WHERE wm.user_id = current_setting('app.current_user_id', true)::uuid
        )
    );

-- Indexes for common queries
CREATE INDEX IF NOT EXISTS idx_file_upload_jobs_task ON file_upload_jobs(task_id);
CREATE INDEX IF NOT EXISTS idx_file_upload_jobs_status ON file_upload_jobs(status);
CREATE INDEX IF NOT EXISTS idx_file_upload_jobs_workspace ON file_upload_jobs(workspace_id);
