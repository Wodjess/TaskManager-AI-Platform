import { useState, useEffect, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { User } from '@supabase/supabase-js';
import { useAuth } from '@/hooks/useAuth';

type AppRole = 'admin' | 'user' | 'super_admin' | 'workspace_admin' | 'workspace_user' | null;

export const useUserRole = (user: User | null) => {
  const { isSessionStable } = useAuth();
  const [role, setRole] = useState<AppRole>(null);
  const [loading, setLoading] = useState(true);
  
  // Cache to prevent re-fetching for the same user
  const cachedUserIdRef = useRef<string | null>(null);
  const cachedRoleRef = useRef<AppRole>(null);

  useEffect(() => {
    // Handle no user case immediately
    if (!user) {
      setRole(null);
      setLoading(false);
      cachedUserIdRef.current = null;
      cachedRoleRef.current = null;
      return;
    }

    // If session not stable yet, keep loading true but don't fetch
    if (!isSessionStable) {
      console.log('[useUserRole] Waiting for session to stabilize...');
      setLoading(true);
      return;
    }

    // If we already have the role cached for this user, use it immediately
    if (user.id === cachedUserIdRef.current && cachedRoleRef.current !== null) {
      console.log('[useUserRole] Using cached role for user:', user.id);
      setRole(cachedRoleRef.current);
      setLoading(false);
      return;
    }

    const fetchUserRole = async () => {
      setLoading(true);

      try {
        console.log('[useUserRole] Fetching role for user:', user.id);
        const { data, error } = await supabase
          .from('user_roles')
          .select('role')
          .eq('user_id', user.id)
          .maybeSingle();

        if (error && error.code !== 'PGRST116') {
          console.error('Error fetching user role:', error);
          setRole('user');
          cachedRoleRef.current = 'user';
        } else if (data) {
          setRole(data.role as AppRole);
          cachedRoleRef.current = data.role as AppRole;
        } else {
          // No role found - fallback to user
          setRole('user');
          cachedRoleRef.current = 'user';
        }
        cachedUserIdRef.current = user.id;
      } catch (error) {
        console.error('Error fetching user role:', error);
        setRole('user');
        cachedRoleRef.current = 'user';
        cachedUserIdRef.current = user.id;
      } finally {
        setLoading(false);
      }
    };

    fetchUserRole();
  }, [user?.id, isSessionStable]);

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
