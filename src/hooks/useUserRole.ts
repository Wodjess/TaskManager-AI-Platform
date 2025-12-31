import { useEffect, useState } from 'react';
import { AuthUser } from '@/hooks/useAuth';

type AppRole = 'admin' | 'user' | 'super_admin' | 'workspace_admin' | 'workspace_user' | null;

export const useUserRole = (user: AuthUser | null) => {
  const [role, setRole] = useState<AppRole>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user) {
      setRole(null);
      setLoading(false);
      return;
    }

    setRole((user.role as AppRole) ?? 'user');
    setLoading(false);
  }, [user?.id, user?.role]);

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
