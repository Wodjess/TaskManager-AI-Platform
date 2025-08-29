-- Create default workspaces for existing users and assign their tasks

DO $$
DECLARE
    user_record RECORD;
    new_workspace_id UUID;
BEGIN
    -- Loop through all existing users who don't have workspaces
    FOR user_record IN 
        SELECT p.user_id, p.username, p.full_name 
        FROM profiles p
        WHERE NOT EXISTS (
            SELECT 1 FROM workspace_members wm 
            WHERE wm.user_id = p.user_id
        )
    LOOP
        -- Create a default workspace for each user
        INSERT INTO public.workspaces (name, description, created_by)
        VALUES (
            COALESCE(user_record.username, user_record.full_name, 'User') || '''s Workspace',
            'Default workspace',
            user_record.user_id
        ) 
        RETURNING id INTO new_workspace_id;
        
        -- Add user as admin to their workspace
        INSERT INTO public.workspace_members (workspace_id, user_id, role)
        VALUES (new_workspace_id, user_record.user_id, 'admin');
        
        -- Assign all their existing tasks to this workspace
        UPDATE public.tasks 
        SET workspace_id = new_workspace_id
        WHERE assigned_to = user_record.user_id AND workspace_id IS NULL;
        
        RAISE NOTICE 'Created workspace % for user %', new_workspace_id, user_record.username;
    END LOOP;
    
    -- Handle any tasks that are unassigned (no assigned_to)
    -- Assign them to the first admin user's workspace if they exist
    DECLARE
        admin_workspace_id UUID;
    BEGIN
        SELECT w.id INTO admin_workspace_id
        FROM workspaces w
        JOIN workspace_members wm ON w.id = wm.workspace_id
        WHERE wm.role = 'admin'
        ORDER BY w.created_at
        LIMIT 1;
        
        IF admin_workspace_id IS NOT NULL THEN
            UPDATE public.tasks 
            SET workspace_id = admin_workspace_id
            WHERE workspace_id IS NULL AND assigned_to IS NULL;
        END IF;
    END;
END $$;