-- Migration: Store large file-finder tool outputs outside LLM prompt history

CREATE TABLE IF NOT EXISTS file_finder_context_artifacts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id UUID NOT NULL REFERENCES file_finder_jobs(id) ON DELETE CASCADE,
    workspace_id UUID NOT NULL,
    phase_label VARCHAR(50),
    iteration INTEGER,
    tool_name VARCHAR(100),
    payload_sha256 CHAR(64) NOT NULL,
    payload_text TEXT NOT NULL,
    payload_chars INTEGER NOT NULL DEFAULT 0,
    summary_text TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ff_context_artifacts_job
ON file_finder_context_artifacts(job_id);

CREATE INDEX IF NOT EXISTS idx_ff_context_artifacts_workspace_created
ON file_finder_context_artifacts(workspace_id, created_at);

CREATE INDEX IF NOT EXISTS idx_ff_context_artifacts_sha
ON file_finder_context_artifacts(payload_sha256);

ALTER TABLE file_finder_context_artifacts ENABLE ROW LEVEL SECURITY;

CREATE POLICY file_finder_context_artifacts_workspace_isolation ON file_finder_context_artifacts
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
