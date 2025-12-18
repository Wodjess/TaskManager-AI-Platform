-- Create SECURITY DEFINER function to check invitation exists (bypasses RLS for unauthenticated users)
CREATE OR REPLACE FUNCTION public.check_invitation_exists(check_email text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM invitations
    WHERE lower(email) = lower(check_email)
      AND used_at IS NULL
      AND expires_at > now()
  )
$$;

-- Create function to handle new user registration - adds to workspace from invitation
CREATE OR REPLACE FUNCTION public.handle_new_user_workspace()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  invitation_record RECORD;
BEGIN
  -- Find the invitation for this user's email
  SELECT id, workspace_id, role INTO invitation_record
  FROM invitations
  WHERE lower(email) = lower(NEW.email)
    AND used_at IS NULL
    AND expires_at > now()
  LIMIT 1;

  -- If invitation found, add user to workspace_members
  IF invitation_record.id IS NOT NULL THEN
    -- Add to workspace_members
    INSERT INTO workspace_members (workspace_id, user_id, role)
    VALUES (invitation_record.workspace_id, NEW.id, invitation_record.role)
    ON CONFLICT (workspace_id, user_id) DO NOTHING;

    -- Mark invitation as used
    UPDATE invitations
    SET used_at = now()
    WHERE id = invitation_record.id;
  END IF;

  RETURN NEW;
END;
$$;

-- Create trigger to run after user is created in auth.users
DROP TRIGGER IF EXISTS on_auth_user_created_workspace ON auth.users;
CREATE TRIGGER on_auth_user_created_workspace
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user_workspace();