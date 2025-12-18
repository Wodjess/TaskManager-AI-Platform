
-- Update handle_new_user to work with invitations system
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  invitation_record RECORD;
BEGIN
  -- Insert profile
  INSERT INTO public.profiles (user_id, username, full_name, created_at, updated_at)
  VALUES (
    NEW.id,
    NEW.raw_user_meta_data ->> 'username',
    NEW.raw_user_meta_data ->> 'full_name',
    now(),
    now()
  );
  
  -- Check for invitation
  SELECT * INTO invitation_record
  FROM public.invitations
  WHERE lower(email) = lower(NEW.email)
    AND used_at IS NULL
    AND (expires_at IS NULL OR expires_at > now())
  LIMIT 1;
  
  IF invitation_record.id IS NOT NULL THEN
    -- Mark invitation as used
    UPDATE public.invitations 
    SET used_at = now() 
    WHERE id = invitation_record.id;
    
    -- Add user to workspace with invited role
    INSERT INTO public.workspace_members (workspace_id, user_id, role)
    VALUES (invitation_record.workspace_id, NEW.id, invitation_record.role);
    
    -- Create global user_role based on invitation role
    IF invitation_record.role IN ('workspace_admin', 'admin') THEN
      INSERT INTO public.user_roles (user_id, role, workspace_id)
      VALUES (NEW.id, 'admin', invitation_record.workspace_id);
    ELSE
      INSERT INTO public.user_roles (user_id, role, workspace_id)
      VALUES (NEW.id, 'user', invitation_record.workspace_id);
    END IF;
  ELSE
    -- No invitation found - user cannot register without invitation
    -- But we still create a basic user role for backwards compatibility
    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, 'user');
  END IF;
  
  RETURN NEW;
END;
$$;

-- Update is_admin to be workspace-aware
CREATE OR REPLACE FUNCTION public.is_admin(_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id
      AND role IN ('admin'::app_role, 'super_admin'::app_role)
  ) OR EXISTS (
    SELECT 1 FROM public.workspace_members
    WHERE user_id = _user_id
      AND role IN ('workspace_admin'::app_role, 'admin'::app_role)
  )
$$;

-- Update has_role to support workspace context  
CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role app_role, _workspace_id uuid DEFAULT NULL)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles
    WHERE user_id = _user_id
      AND role = _role
      AND (workspace_id = _workspace_id OR (_workspace_id IS NULL AND workspace_id IS NULL))
  )
$$;
