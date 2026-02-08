-- Migration: Create problem_reports table for task issue reporting
-- Run this on your PostgreSQL database

CREATE TABLE IF NOT EXISTS problem_reports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id UUID NOT NULL,
    task_id UUID NOT NULL,
    reporter_id UUID NOT NULL,
    assigned_admin_id UUID NOT NULL,
    status TEXT NOT NULL DEFAULT 'open'
        CHECK (status = ANY (ARRAY['open','resolved'])),
    summary TEXT NOT NULL,
    details TEXT,
    payload JSONB,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    resolved_at TIMESTAMP WITH TIME ZONE,
    resolved_by UUID,
    resolution_note TEXT,
    telegram_chat_id BIGINT,
    telegram_message_id BIGINT,
    CONSTRAINT problem_reports_workspace_id_fkey
        FOREIGN KEY (workspace_id) REFERENCES public.workspaces(id)
        ON DELETE CASCADE,
    CONSTRAINT problem_reports_task_id_fkey
        FOREIGN KEY (task_id) REFERENCES public.tasks(id)
        ON DELETE CASCADE,
    CONSTRAINT problem_reports_reporter_id_fkey
        FOREIGN KEY (reporter_id) REFERENCES public.auth_credentials(id)
        ON DELETE RESTRICT,
    CONSTRAINT problem_reports_assigned_admin_id_fkey
        FOREIGN KEY (assigned_admin_id) REFERENCES public.auth_credentials(id)
        ON DELETE RESTRICT,
    CONSTRAINT problem_reports_resolved_by_fkey
        FOREIGN KEY (resolved_by) REFERENCES public.auth_credentials(id)
        ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_problem_reports_workspace_id ON problem_reports(workspace_id);
CREATE INDEX IF NOT EXISTS idx_problem_reports_task_id ON problem_reports(task_id);
CREATE INDEX IF NOT EXISTS idx_problem_reports_assigned_admin ON problem_reports(assigned_admin_id);
CREATE INDEX IF NOT EXISTS idx_problem_reports_status ON problem_reports(status);
