
-- =====================================================
-- PHASE 1.1: ADD ENUM VALUES (must be committed first)
-- =====================================================
ALTER TYPE app_role ADD VALUE IF NOT EXISTS 'super_admin';
ALTER TYPE app_role ADD VALUE IF NOT EXISTS 'workspace_admin';
ALTER TYPE app_role ADD VALUE IF NOT EXISTS 'workspace_user';
