-- Create function to check if user can be invited (not already invited or registered)
CREATE OR REPLACE FUNCTION public.check_user_can_be_invited(check_email text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  result jsonb;
  existing_invitation record;
  existing_user_id uuid;
  workspace_name text;
BEGIN
  -- Check for active invitation in ANY workspace
  SELECT i.id, i.workspace_id, w.name 
  INTO existing_invitation
  FROM invitations i
  LEFT JOIN workspaces w ON w.id = i.workspace_id
  WHERE lower(i.email) = lower(check_email)
    AND i.used_at IS NULL
    AND (i.expires_at IS NULL OR i.expires_at > now())
  LIMIT 1;

  IF existing_invitation.id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'can_invite', false,
      'reason', 'already_invited',
      'workspace_name', existing_invitation.name
    );
  END IF;

  -- Check if user is already registered
  SELECT id INTO existing_user_id
  FROM auth.users
  WHERE lower(email) = lower(check_email);

  IF existing_user_id IS NOT NULL THEN
    SELECT w.name INTO workspace_name
    FROM workspace_members wm
    JOIN workspaces w ON w.id = wm.workspace_id
    WHERE wm.user_id = existing_user_id
    LIMIT 1;

    RETURN jsonb_build_object(
      'can_invite', false,
      'reason', 'already_registered',
      'workspace_name', COALESCE(workspace_name, 'Неизвестный')
    );
  END IF;

  RETURN jsonb_build_object('can_invite', true);
END;
$$;