import { useEffect, useState } from 'react';
import { api } from '@/integrations/api/client';
import { useAuth } from '@/hooks/useAuth';

const CURRENT_WORKSPACE_KEY = 'current_workspace_id';

export const useWorkspace = () => {
  const { user } = useAuth();
  const [currentWorkspaceId, setCurrentWorkspaceId] = useState<string | null>(() => {
    return localStorage.getItem(CURRENT_WORKSPACE_KEY);
  });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const initWorkspace = async () => {
      if (!user) {
        setLoading(false);
        return;
      }

      const savedId = localStorage.getItem(CURRENT_WORKSPACE_KEY);

      try {
        const workspaces = await api.get<{ id: string }[]>('/workspaces');
        if (savedId && workspaces.some((ws) => ws.id === savedId)) {
          setCurrentWorkspaceId(savedId);
          setLoading(false);
          return;
        }

        if (workspaces.length > 0) {
          localStorage.setItem(CURRENT_WORKSPACE_KEY, workspaces[0].id);
          setCurrentWorkspaceId(workspaces[0].id);
        }
      } catch (error) {
        console.error('Failed to load workspaces:', error);
      }

      setLoading(false);
    };

    initWorkspace();
  }, [user]);

  const setWorkspace = (workspaceId: string) => {
    localStorage.setItem(CURRENT_WORKSPACE_KEY, workspaceId);
    setCurrentWorkspaceId(workspaceId);
  };

  return { currentWorkspaceId, setWorkspace, loading };
};
