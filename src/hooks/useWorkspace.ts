import { useState, useEffect } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from './useAuth';

export interface Workspace {
  id: string;
  name: string;
  description?: string;
  created_at: string;
  created_by: string;
  user_role: 'admin' | 'user';
}

export const useWorkspace = () => {
  const { user } = useAuth();
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [currentWorkspace, setCurrentWorkspace] = useState<Workspace | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchWorkspaces = async () => {
      if (!user) {
        console.log('DEBUG: No user found, clearing workspaces');
        setWorkspaces([]);
        setCurrentWorkspace(null);
        setLoading(false);
        return;
      }

      console.log('DEBUG: Fetching workspaces for user:', user.id);

      try {
        const { data, error } = await supabase
          .from('workspace_members')
          .select(`
            workspace:workspaces(id, name, description, created_at, created_by),
            role
          `)
          .eq('user_id', user.id);

        console.log('DEBUG: Workspace query result:', { data, error });

        if (error) {
          console.error('Error fetching workspaces:', error);
          setLoading(false);
          return;
        }

        const userWorkspaces = data.map(item => ({
          id: item.workspace.id,
          name: item.workspace.name,
          description: item.workspace.description,
          created_at: item.workspace.created_at,
          created_by: item.workspace.created_by,
          user_role: item.role
        }));

        console.log('DEBUG: User workspaces:', userWorkspaces);
        setWorkspaces(userWorkspaces);
        
        // Set first workspace as current if none selected
        if (userWorkspaces.length > 0 && !currentWorkspace) {
          console.log('DEBUG: Setting current workspace to:', userWorkspaces[0]);
          setCurrentWorkspace(userWorkspaces[0]);
        }
      } catch (error) {
        console.error('Error fetching workspaces:', error);
      } finally {
        setLoading(false);
      }
    };

    fetchWorkspaces();
  }, [user, currentWorkspace]);

  const createWorkspace = async (name: string, description?: string) => {
    if (!user) return { error: { message: 'User not authenticated' } };

    try {
      const { data: workspace, error: workspaceError } = await supabase
        .from('workspaces')
        .insert({
          name,
          description,
          created_by: user.id
        })
        .select()
        .single();

      if (workspaceError) {
        return { error: workspaceError };
      }

      // Add user as admin to the workspace
      const { error: memberError } = await supabase
        .from('workspace_members')
        .insert({
          workspace_id: workspace.id,
          user_id: user.id,
          role: 'admin'
        });

      if (memberError) {
        return { error: memberError };
      }

      // Refresh workspaces
      const newWorkspace = {
        ...workspace,
        user_role: 'admin' as const
      };
      
      setWorkspaces(prev => [...prev, newWorkspace]);
      setCurrentWorkspace(newWorkspace);

      return { error: null };
    } catch (error) {
      return { error: { message: 'Failed to create workspace' } };
    }
  };

  const switchWorkspace = (workspace: Workspace) => {
    setCurrentWorkspace(workspace);
  };

  const inviteUserToWorkspace = async (email: string, workspaceId: string, role: 'admin' | 'user' = 'user') => {
    try {
      // For now, we'll just add the invitation logic
      // In a real app, you'd want to send an email invitation
      
      // First check if user exists
      const { data: profiles, error: profileError } = await supabase
        .from('profiles')
        .select('user_id')
        .eq('username', email) // Assuming email is stored as username
        .single();

      if (profileError || !profiles) {
        return { error: { message: 'User not found' } };
      }

      // Add user to workspace
      const { error } = await supabase
        .from('workspace_members')
        .insert({
          workspace_id: workspaceId,
          user_id: profiles.user_id,
          role
        });

      if (error) {
        return { error };
      }

      return { error: null };
    } catch (error) {
      return { error: { message: 'Failed to invite user' } };
    }
  };

  const isWorkspaceAdmin = (workspaceId?: string) => {
    if (!workspaceId) return currentWorkspace?.user_role === 'admin';
    const workspace = workspaces.find(w => w.id === workspaceId);
    return workspace?.user_role === 'admin';
  };

  return {
    workspaces,
    currentWorkspace,
    loading,
    createWorkspace,
    switchWorkspace,
    inviteUserToWorkspace,
    isWorkspaceAdmin
  };
};