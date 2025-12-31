import { useEffect, useState } from 'react';
import { AuthUser } from '@/hooks/useAuth';

type AppRole = 'admin' | 'user' | null;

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

  const isSuperAdmin = Boolean(user?.is_super_admin);
  const isAdmin = role === 'admin';
  const isUser = role === 'user';

  return {
    role,
    isSuperAdmin,
    isAdmin,
    isUser,
    loading,
  };
};
