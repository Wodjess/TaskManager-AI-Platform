-- Удалить небезопасные политики
DROP POLICY IF EXISTS "Admins can view model settings" ON ai_model_settings;
DROP POLICY IF EXISTS "Admins can insert model settings" ON ai_model_settings;
DROP POLICY IF EXISTS "Admins can update model settings" ON ai_model_settings;

-- Создать изолированные политики
CREATE POLICY "Workspace admins can view model settings"
ON ai_model_settings FOR SELECT
USING (
  is_super_admin(auth.uid()) OR
  is_workspace_admin(auth.uid(), workspace_id) OR
  workspace_id IS NULL
);

CREATE POLICY "Workspace admins can insert model settings"
ON ai_model_settings FOR INSERT
WITH CHECK (
  is_super_admin(auth.uid()) OR
  is_workspace_admin(auth.uid(), workspace_id)
);

CREATE POLICY "Workspace admins can update model settings"
ON ai_model_settings FOR UPDATE
USING (
  is_super_admin(auth.uid()) OR
  is_workspace_admin(auth.uid(), workspace_id)
);