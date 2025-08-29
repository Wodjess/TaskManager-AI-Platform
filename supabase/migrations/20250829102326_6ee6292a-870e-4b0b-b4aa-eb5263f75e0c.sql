-- Create workspaces table
CREATE TABLE public.workspaces (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  created_by UUID NOT NULL
);

-- Create workspace_members table for user-workspace relationships
CREATE TABLE public.workspace_members (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  role app_role NOT NULL DEFAULT 'user',
  joined_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  UNIQUE(workspace_id, user_id)
);

-- Add workspace_id to tasks table
ALTER TABLE public.tasks ADD COLUMN workspace_id UUID REFERENCES public.workspaces(id) ON DELETE CASCADE;

-- Update user_roles to be workspace-specific
ALTER TABLE public.user_roles ADD COLUMN workspace_id UUID REFERENCES public.workspaces(id) ON DELETE CASCADE;
ALTER TABLE public.user_roles DROP CONSTRAINT IF EXISTS user_roles_user_id_role_key;
ALTER TABLE public.user_roles ADD CONSTRAINT user_roles_unique UNIQUE (user_id, role, workspace_id);

-- Enable RLS on new tables
ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workspace_members ENABLE ROW LEVEL SECURITY;

-- RLS Policies for workspaces table
CREATE POLICY "Users can view workspaces they belong to" 
ON public.workspaces 
FOR SELECT 
USING (
  EXISTS (
    SELECT 1 FROM public.workspace_members 
    WHERE workspace_id = workspaces.id AND user_id = auth.uid()
  )
);

CREATE POLICY "Users can create workspaces" 
ON public.workspaces 
FOR INSERT 
WITH CHECK (auth.uid() = created_by);

CREATE POLICY "Workspace admins can update workspaces" 
ON public.workspaces 
FOR UPDATE 
USING (
  EXISTS (
    SELECT 1 FROM public.workspace_members 
    WHERE workspace_id = workspaces.id 
    AND user_id = auth.uid() 
    AND role = 'admin'
  )
);

-- RLS Policies for workspace_members table
CREATE POLICY "Users can view workspace members they belong to" 
ON public.workspace_members 
FOR SELECT 
USING (
  EXISTS (
    SELECT 1 FROM public.workspace_members wm 
    WHERE wm.workspace_id = workspace_members.workspace_id 
    AND wm.user_id = auth.uid()
  )
);

CREATE POLICY "Workspace admins can manage members" 
ON public.workspace_members 
FOR ALL 
USING (
  EXISTS (
    SELECT 1 FROM public.workspace_members 
    WHERE workspace_id = workspace_members.workspace_id 
    AND user_id = auth.uid() 
    AND role = 'admin'
  )
);

CREATE POLICY "Users can join workspaces when invited" 
ON public.workspace_members 
FOR INSERT 
WITH CHECK (auth.uid() = user_id);

-- Update existing RLS policies for tasks to be workspace-aware
DROP POLICY IF EXISTS "Users can view their assigned tasks" ON public.tasks;
DROP POLICY IF EXISTS "Users can update their assigned tasks" ON public.tasks;
DROP POLICY IF EXISTS "Admins can view all tasks" ON public.tasks;
DROP POLICY IF EXISTS "Admins can create tasks" ON public.tasks;
DROP POLICY IF EXISTS "Admins can update all tasks" ON public.tasks;
DROP POLICY IF EXISTS "Admins can delete tasks" ON public.tasks;

CREATE POLICY "Users can view tasks in their workspaces" 
ON public.tasks 
FOR SELECT 
USING (
  EXISTS (
    SELECT 1 FROM public.workspace_members 
    WHERE workspace_id = tasks.workspace_id 
    AND user_id = auth.uid()
  )
);

CREATE POLICY "Users can update their assigned tasks in their workspaces" 
ON public.tasks 
FOR UPDATE 
USING (
  auth.uid() = assigned_to AND
  EXISTS (
    SELECT 1 FROM public.workspace_members 
    WHERE workspace_id = tasks.workspace_id 
    AND user_id = auth.uid()
  )
);

CREATE POLICY "Workspace admins can manage all tasks in their workspace" 
ON public.tasks 
FOR ALL 
USING (
  EXISTS (
    SELECT 1 FROM public.workspace_members 
    WHERE workspace_id = tasks.workspace_id 
    AND user_id = auth.uid() 
    AND role = 'admin'
  )
);

-- Update user_roles policies to be workspace-aware
DROP POLICY IF EXISTS "Users can view their own roles" ON public.user_roles;
DROP POLICY IF EXISTS "Admins can view all user roles" ON public.user_roles;
DROP POLICY IF EXISTS "Admins can insert user roles" ON public.user_roles;
DROP POLICY IF EXISTS "Admins can update user roles" ON public.user_roles;

CREATE POLICY "Users can view their roles in workspaces they belong to" 
ON public.user_roles 
FOR SELECT 
USING (
  user_id = auth.uid() OR
  EXISTS (
    SELECT 1 FROM public.workspace_members 
    WHERE workspace_id = user_roles.workspace_id 
    AND user_id = auth.uid() 
    AND role = 'admin'
  )
);

CREATE POLICY "Workspace admins can manage user roles in their workspace" 
ON public.user_roles 
FOR ALL 
USING (
  EXISTS (
    SELECT 1 FROM public.workspace_members 
    WHERE workspace_id = user_roles.workspace_id 
    AND user_id = auth.uid() 
    AND role = 'admin'
  )
);

-- Update has_role function to be workspace-aware
CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role app_role, _workspace_id uuid DEFAULT NULL)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles
    WHERE user_id = _user_id
      AND role = _role
      AND (workspace_id = _workspace_id OR (_workspace_id IS NULL AND workspace_id IS NULL))
  )
$function$;

-- Create function to get user's current workspace
CREATE OR REPLACE FUNCTION public.get_user_workspaces(_user_id uuid)
RETURNS TABLE(workspace_id uuid, workspace_name text, user_role app_role)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  SELECT w.id, w.name, wm.role
  FROM public.workspaces w
  JOIN public.workspace_members wm ON w.id = wm.workspace_id
  WHERE wm.user_id = _user_id
  ORDER BY w.created_at DESC
$function$;

-- Update trigger to create default workspace for new users
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  default_workspace_id uuid;
BEGIN
  -- Insert profile
  INSERT INTO public.profiles (user_id, username, full_name)
  VALUES (
    NEW.id, 
    NEW.raw_user_meta_data ->> 'username',
    NEW.raw_user_meta_data ->> 'full_name'
  );
  
  -- Create default workspace for the user
  INSERT INTO public.workspaces (name, description, created_by)
  VALUES (
    (NEW.raw_user_meta_data ->> 'username') || '''s Workspace',
    'Default workspace',
    NEW.id
  ) RETURNING id INTO default_workspace_id;
  
  -- Add user as admin to their default workspace
  INSERT INTO public.workspace_members (workspace_id, user_id, role)
  VALUES (default_workspace_id, NEW.id, 'admin');
  
  -- Assign global role based on username or email (for system-wide admin)
  IF (NEW.raw_user_meta_data ->> 'username') = 'Nick' OR 
     NEW.email ILIKE '%admin%' OR 
     NEW.email = 'admin@example.com' THEN
    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, 'admin');
  ELSE
    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, 'user');
  END IF;
  
  RETURN NEW;
END;
$function$;

-- Add triggers for updated_at
CREATE TRIGGER update_workspaces_updated_at
BEFORE UPDATE ON public.workspaces
FOR EACH ROW
EXECUTE FUNCTION public.update_updated_at_column();