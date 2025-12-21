import { useState, useEffect } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';

const CURRENT_WORKSPACE_KEY = 'current_workspace_id';

export const useWorkspace = () => {
  const { user, isSessionStable } = useAuth();
  const [currentWorkspaceId, setCurrentWorkspaceId] = useState<string | null>(() => {
    return localStorage.getItem(CURRENT_WORKSPACE_KEY);
  });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const initWorkspace = async () => {
      // Don't fetch until session is stable
      if (!user || !isSessionStable) {
        setLoading(false);
        return;
      }

      setLoading(true);

      // If we have a workspace in localStorage, verify it's still valid
      const savedId = localStorage.getItem(CURRENT_WORKSPACE_KEY);
      
      if (savedId) {
        // Verify user is still a member
        const { data: membership } = await supabase
          .from('workspace_members')
          .select('workspace_id')
          .eq('user_id', user.id)
          .eq('workspace_id', savedId)
          .maybeSingle();

        if (membership) {
          setCurrentWorkspaceId(savedId);
          setLoading(false);
          return;
        }
      }

      // No valid saved workspace, fetch user's first workspace
      const { data: memberData } = await supabase
        .from('workspace_members')
        .select('workspace_id')
        .eq('user_id', user.id)
        .limit(1)
        .maybeSingle();

      if (memberData) {
        localStorage.setItem(CURRENT_WORKSPACE_KEY, memberData.workspace_id);
        setCurrentWorkspaceId(memberData.workspace_id);
      }

      setLoading(false);
    };

    initWorkspace();
  }, [user, isSessionStable]);

  const setWorkspace = (workspaceId: string) => {
    localStorage.setItem(CURRENT_WORKSPACE_KEY, workspaceId);
    setCurrentWorkspaceId(workspaceId);
  };

  return { currentWorkspaceId, setWorkspace, loading };
};
