-- Move all tasks to Nick's workspace (fixed)

DO $$
DECLARE
    nick_workspace_id UUID;
    nick_user_id UUID;
    tasks_moved INTEGER;
BEGIN
    -- Find Nick's user ID and workspace
    SELECT p.user_id INTO nick_user_id
    FROM profiles p 
    WHERE p.username = 'Nick' 
    LIMIT 1;
    
    IF nick_user_id IS NULL THEN
        RAISE NOTICE 'Nick user not found';
        RETURN;
    END IF;
    
    -- Get Nick's workspace
    SELECT w.id INTO nick_workspace_id
    FROM workspaces w
    WHERE w.created_by = nick_user_id
    LIMIT 1;
    
    IF nick_workspace_id IS NULL THEN
        RAISE NOTICE 'Nick workspace not found';
        RETURN;
    END IF;
    
    -- Move ALL tasks to Nick's workspace
    UPDATE public.tasks 
    SET workspace_id = nick_workspace_id
    WHERE workspace_id != nick_workspace_id OR workspace_id IS NULL;
    
    GET DIAGNOSTICS tasks_moved = ROW_COUNT;
    
    -- Add Nick as admin to all other workspaces (so he can see everything)
    INSERT INTO public.workspace_members (workspace_id, user_id, role)
    SELECT DISTINCT w.id, nick_user_id, 'admin'::app_role
    FROM workspaces w
    WHERE w.id != nick_workspace_id
    AND NOT EXISTS (
        SELECT 1 FROM workspace_members wm 
        WHERE wm.workspace_id = w.id AND wm.user_id = nick_user_id
    );
    
    RAISE NOTICE 'Moved % tasks to Nick workspace: %', tasks_moved, nick_workspace_id;
END $$;