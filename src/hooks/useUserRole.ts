import { useState, useEffect } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { User } from '@supabase/supabase-js';

type AppRole = 'admin' | 'user' | 'super_admin' | 'workspace_admin' | 'workspace_user' | null;

export const useUserRole = (user: User | null) => {
  const [role, setRole] = useState<AppRole>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchUserRole = async () => {
      if (!user) {
        setRole(null);
        setLoading(false);
        return;
      }

      setLoading(true);

      try {
        const { data, error } = await supabase
          .from('user_roles')
          .select('role')
          .eq('user_id', user.id)
          .single();

        if (error) {
          console.error('Error fetching user role:', error);
          setRole('user');
        } else {
          setRole(data.role as AppRole);
        }
      } catch (error) {
        console.error('Error fetching user role:', error);
        setRole('user');
      } finally {
        setLoading(false);
      }
    };

    fetchUserRole();
  }, [user?.id]);

  const isSuperAdmin = role === 'super_admin';
  const isAdmin = role === 'admin' || role === 'workspace_admin' || role === 'super_admin';
  const isUser = role === 'user' || role === 'workspace_user';

  return {
    role,
    isSuperAdmin,
    isAdmin,
    isUser,
    loading,
  };
};
