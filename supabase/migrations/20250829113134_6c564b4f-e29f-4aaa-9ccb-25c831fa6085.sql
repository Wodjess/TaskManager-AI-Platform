-- First drop all existing policies for workspaces table
DO $$ 
DECLARE 
    r RECORD;
BEGIN
    FOR r IN (SELECT policyname FROM pg_policies WHERE tablename = 'workspaces' AND schemaname = 'public') LOOP
        EXECUTE 'DROP POLICY IF EXISTS ' || quote_ident(r.policyname) || ' ON public.workspaces';
    END LOOP;
END $$;

-- Re-enable RLS
ALTER TABLE public.workspaces ENABLE ROW LEVEL SECURITY;

-- Create new working policies
CREATE POLICY "Allow authenticated users to create workspaces" ON public.workspaces
FOR INSERT 
TO authenticated
WITH CHECK (auth.uid() = created_by);

CREATE POLICY "Users can view workspaces they belong to" ON public.workspaces
FOR SELECT 
TO authenticated
USING (user_is_in_workspace(auth.uid(), id));

CREATE POLICY "Workspace admins can update workspaces" ON public.workspaces
FOR UPDATE 
TO authenticated
USING (user_is_workspace_admin(auth.uid(), id));