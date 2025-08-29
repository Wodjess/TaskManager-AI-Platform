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
        setWorkspaces([]);
        setCurrentWorkspace(null);
        setLoading(false);
        return;
      }

      try {
        const { data, error } = await supabase
          .from('workspace_members')
          .select(`
            workspace:workspaces(id, name, description, created_at, created_by),
            role
          `)
          .eq('user_id', user.id);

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

        setWorkspaces(userWorkspaces);
        
        // Set first workspace as current if none selected
        if (userWorkspaces.length > 0 && !currentWorkspace) {
          setCurrentWorkspace(userWorkspaces[0]);
        }
      } catch (error) {
        console.error('Error fetching workspaces:', error);
      } finally {
        setLoading(false);
      }
    };

    fetchWorkspaces();
  }, [user]);

  const createWorkspace = async (name: string, description?: string) => {
    if (!user) return { error: { message: 'User not authenticated' } };

    try {
      console.log('Creating workspace with user:', user.id);
      
      // Get the current user to ensure we have the correct ID
      const { data: { user: currentUser } } = await supabase.auth.getUser();
      if (!currentUser) return { error: { message: 'User not authenticated' } };
      
      console.log('Current user from getUser:', currentUser.id);
      console.log('Auth session:', await supabase.auth.getSession());

      const { data: workspace, error: workspaceError } = await supabase
        .from('workspaces')
        .insert({
          name,
          description,
          created_by: currentUser.id
        })
        .select()
        .single();

      if (workspaceError) {
        console.error('Workspace creation error:', workspaceError);
        return { error: workspaceError };
      }

      // Add user as admin to the workspace
      const { error: memberError } = await supabase
        .from('workspace_members')
        .insert({
          workspace_id: workspace.id,
          user_id: currentUser.id,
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
    console.log('🔄 Switching workspace from:', currentWorkspace?.name, 'to:', workspace.name);
    console.log('🔄 Old workspace ID:', currentWorkspace?.id);
    console.log('🔄 New workspace ID:', workspace.id);
    console.log('🔄 New workspace name has spaces?', workspace.name.includes(' '));
    console.log('🔄 New workspace name chars:', Array.from(workspace.name).map((c, i) => `${i}:"${c}"(${c.charCodeAt(0)})`));
    console.log('🔄 New workspace data:', JSON.stringify(workspace, null, 2));
    
    // Force immediate update
    setCurrentWorkspace(workspace);
    console.log('✅ Workspace switch completed to:', workspace.name);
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

  const deleteWorkspace = async (workspaceId: string) => {
    if (!user) return { error: { message: 'User not authenticated' } };

    try {
      // Check if user is admin of this workspace
      const workspace = workspaces.find(w => w.id === workspaceId);
      if (!workspace || workspace.user_role !== 'admin') {
        return { error: { message: 'Insufficient permissions' } };
      }

      // Delete all workspace members first
      const { error: membersError } = await supabase
        .from('workspace_members')
        .delete()
        .eq('workspace_id', workspaceId);

      if (membersError) {
        return { error: membersError };
      }

      // Delete all tasks in the workspace
      const { error: tasksError } = await supabase
        .from('tasks')
        .delete()
        .eq('workspace_id', workspaceId);

      if (tasksError) {
        return { error: tasksError };
      }

      // Delete the workspace itself
      const { error: workspaceError } = await supabase
        .from('workspaces')
        .delete()
        .eq('id', workspaceId);

      if (workspaceError) {
        return { error: workspaceError };
      }

      // Remove from local state
      setWorkspaces(prev => prev.filter(w => w.id !== workspaceId));
      
      // If deleting current workspace, switch to another one
      if (currentWorkspace?.id === workspaceId) {
        const remainingWorkspaces = workspaces.filter(w => w.id !== workspaceId);
        setCurrentWorkspace(remainingWorkspaces.length > 0 ? remainingWorkspaces[0] : null);
      }

      return { error: null };
    } catch (error) {
      return { error: { message: 'Failed to delete workspace' } };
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
    deleteWorkspace,
    switchWorkspace,
    inviteUserToWorkspace,
    isWorkspaceAdmin
  };
};