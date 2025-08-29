-- Move all tasks to the currently logged-in Nick's workspace

DO $$
DECLARE
    current_nick_workspace_id UUID;
    nick_with_space_user_id UUID;
    tasks_moved INTEGER;
BEGIN
    -- Find the Nick with space (currently logged in user)
    SELECT user_id INTO nick_with_space_user_id
    FROM profiles 
    WHERE user_id = '972b4630-18d5-495f-bd51-c5e1591d2f6b';
    
    -- Get his workspace ("Nick 's Workspace")
    SELECT w.id INTO current_nick_workspace_id
    FROM workspaces w
    WHERE w.created_by = nick_with_space_user_id;
    
    -- Move ALL tasks to the currently logged-in Nick's workspace
    UPDATE public.tasks 
    SET workspace_id = current_nick_workspace_id;
    
    GET DIAGNOSTICS tasks_moved = ROW_COUNT;
    
    -- Also add all users to this workspace so they can be assigned tasks
    INSERT INTO public.workspace_members (workspace_id, user_id, role)
    SELECT current_nick_workspace_id, p.user_id, 'user'::app_role
    FROM profiles p
    WHERE p.user_id != nick_with_space_user_id
    AND NOT EXISTS (
        SELECT 1 FROM workspace_members wm 
        WHERE wm.workspace_id = current_nick_workspace_id 
        AND wm.user_id = p.user_id
    );
    
    RAISE NOTICE 'Moved % tasks to current Nick workspace: %', tasks_moved, current_nick_workspace_id;
END $$;