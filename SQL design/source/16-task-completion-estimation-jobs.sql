-- Migration: Task completion estimation v2 jobs (background, multi-stage)

CREATE TABLE IF NOT EXISTS task_completion_estimation_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    task_id UUID NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    workspace_id UUID NOT NULL,
    requested_by_user_id UUID,
    assignee_git_username VARCHAR(255) NOT NULL,
    trigger_source VARCHAR(64) NOT NULL DEFAULT 'manual',
    status VARCHAR(50) NOT NULL DEFAULT 'pending',
    stage VARCHAR(50) NOT NULL DEFAULT 'queued',
    progress INTEGER NOT NULL DEFAULT 0,
    started_at_snapshot TIMESTAMPTZ NOT NULL,
    completed_at_snapshot TIMESTAMPTZ NOT NULL,
    total_commits INTEGER NOT NULL DEFAULT 0,
    processed_commits INTEGER NOT NULL DEFAULT 0,
    relevant_commits INTEGER NOT NULL DEFAULT 0,
    result JSONB,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_tce_jobs_task_id
ON task_completion_estimation_jobs(task_id);

CREATE INDEX IF NOT EXISTS idx_tce_jobs_workspace_status
ON task_completion_estimation_jobs(workspace_id, status);

CREATE INDEX IF NOT EXISTS idx_tce_jobs_updated_at
ON task_completion_estimation_jobs(updated_at);

CREATE TABLE IF NOT EXISTS task_completion_estimation_commits (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id UUID NOT NULL REFERENCES task_completion_estimation_jobs(id) ON DELETE CASCADE,
    workspace_id UUID NOT NULL,
    repo VARCHAR(512) NOT NULL,
    branch VARCHAR(255) NOT NULL,
    commit_sha VARCHAR(128) NOT NULL,
    commit_message TEXT NOT NULL DEFAULT '',
    commit_timestamp TIMESTAMPTZ,
    meta JSONB,
    files_preview JSONB,
    details JSONB,
    relevance VARCHAR(20),
    relevance_percent INTEGER,
    relevance_reasoning TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_task_completion_commit_job_repo_sha UNIQUE (job_id, repo, commit_sha)
);

CREATE INDEX IF NOT EXISTS idx_tce_commits_job
ON task_completion_estimation_commits(job_id);

CREATE INDEX IF NOT EXISTS idx_tce_commits_workspace
ON task_completion_estimation_commits(workspace_id);

CREATE INDEX IF NOT EXISTS idx_tce_commits_relevance
ON task_completion_estimation_commits(job_id, relevance, relevance_percent);

CREATE TABLE IF NOT EXISTS task_completion_context_artifacts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id UUID NOT NULL REFERENCES task_completion_estimation_jobs(id) ON DELETE CASCADE,
    workspace_id UUID NOT NULL,
    stage_label VARCHAR(50),
    iteration INTEGER,
    payload_sha256 CHAR(64) NOT NULL,
    payload_text TEXT NOT NULL,
    payload_chars INTEGER NOT NULL DEFAULT 0,
    summary_text TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tce_artifacts_job
ON task_completion_context_artifacts(job_id);

CREATE INDEX IF NOT EXISTS idx_tce_artifacts_workspace_created
ON task_completion_context_artifacts(workspace_id, created_at);

CREATE INDEX IF NOT EXISTS idx_tce_artifacts_sha
ON task_completion_context_artifacts(payload_sha256);

ALTER TABLE task_completion_estimation_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_completion_estimation_commits ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_completion_context_artifacts ENABLE ROW LEVEL SECURITY;

CREATE POLICY task_completion_estimation_jobs_workspace_isolation
ON task_completion_estimation_jobs
FOR ALL
USING (
    workspace_id IN (
        SELECT wm.workspace_id
        FROM workspace_members wm
        WHERE wm.user_id = (
            SELECT id
            FROM auth_credentials
            WHERE id = current_setting('app.current_user_id', true)::uuid
        )
    )
    OR EXISTS (
        SELECT 1
        FROM auth_credentials ac
        WHERE ac.id = current_setting('app.current_user_id', true)::uuid
          AND ac.is_super_admin = true
    )
);

CREATE POLICY task_completion_estimation_commits_workspace_isolation
ON task_completion_estimation_commits
FOR ALL
USING (
    workspace_id IN (
        SELECT wm.workspace_id
        FROM workspace_members wm
        WHERE wm.user_id = (
            SELECT id
            FROM auth_credentials
            WHERE id = current_setting('app.current_user_id', true)::uuid
        )
    )
    OR EXISTS (
        SELECT 1
        FROM auth_credentials ac
        WHERE ac.id = current_setting('app.current_user_id', true)::uuid
          AND ac.is_super_admin = true
    )
);

CREATE POLICY task_completion_context_artifacts_workspace_isolation
ON task_completion_context_artifacts
FOR ALL
USING (
    workspace_id IN (
        SELECT wm.workspace_id
        FROM workspace_members wm
        WHERE wm.user_id = (
            SELECT id
            FROM auth_credentials
            WHERE id = current_setting('app.current_user_id', true)::uuid
        )
    )
    OR EXISTS (
        SELECT 1
        FROM auth_credentials ac
        WHERE ac.id = current_setting('app.current_user_id', true)::uuid
          AND ac.is_super_admin = true
    )
);
