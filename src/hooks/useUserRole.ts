import { useState, useEffect } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from './useAuth';

export const useUserRole = (workspaceId?: string) => {
  const { user } = useAuth();
  const [role, setRole] = useState<'admin' | 'user' | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchUserRole = async () => {
      if (!user) {
        setRole(null);
        setLoading(false);
        return;
      }

      try {
        // If workspace-specific role is requested
        if (workspaceId) {
          const { data, error } = await supabase
            .from('workspace_members')
            .select('role')
            .eq('user_id', user.id)
            .eq('workspace_id', workspaceId)
            .single();

          if (error) {
            console.error('Error fetching workspace role:', error);
            setRole('user'); // Default to user role
          } else {
            setRole(data.role);
          }
        } else {
          // Check for global admin role (no workspace)
          const { data, error } = await supabase
            .from('user_roles')
            .select('role')
            .eq('user_id', user.id)
            .is('workspace_id', null)
            .single();

          if (error) {
            console.error('Error fetching user role:', error);
            setRole('user'); // Default to user role
          } else {
            setRole(data.role);
          }
        }
      } catch (error) {
        console.error('Error fetching user role:', error);
        setRole('user');
      } finally {
        setLoading(false);
      }
    };

    fetchUserRole();
  }, [user, workspaceId]);

  const isAdmin = role === 'admin';
  const isUser = role === 'user';

  return {
    role,
    isAdmin,
    isUser,
    loading,
  };
};