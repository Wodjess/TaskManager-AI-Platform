import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, clearAuthTokens, parseAccessToken, setAuthTokens } from '@/integrations/api/client';
import { useToast } from '@/hooks/use-toast';
import { subscribeToPushNotifications, getNotificationPermission } from '@/utils/notifications';

export interface AuthUser {
  id: string;
  role?: string;
  workspace_id?: string;
  is_super_admin?: boolean;
}

interface TokenPair {
  access_token: string;
  refresh_token: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  signUp: (invitationId: string, password: string, username: string, fullName: string) => Promise<{ error: { message: string } | null }>;
  signIn: (email: string, password: string) => Promise<{ error: { message: string } | null }>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const buildUserFromToken = () => {
  const payload = parseAccessToken();
  if (!payload?.sub) {
    return null;
  }

  return {
    id: payload.sub,
    role: payload.role,
    workspace_id: payload.workspace_id,
    is_super_admin: payload.is_super_admin,
  } as AuthUser;
};

export const AuthProvider = ({ children }: { children: React.ReactNode }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const { toast } = useToast();

  const syncUserFromStorage = useCallback(() => {
    setUser(buildUserFromToken());
  }, []);

  useEffect(() => {
    syncUserFromStorage();
    setLoading(false);
  }, [syncUserFromStorage]);

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key === 'access_token' || event.key === 'refresh_token') {
        syncUserFromStorage();
      }
    };

    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [syncUserFromStorage]);

  // Subscribe to push notifications after successful auth if permission granted
  const setupPushNotifications = useCallback(async () => {
    const permission = getNotificationPermission();
    if (permission === 'granted') {
      try {
        await subscribeToPushNotifications();
      } catch (error) {
        console.error('Failed to setup push notifications:', error);
      }
    }
  }, []);

  const signUp = async (invitationId: string, password: string, username: string, fullName: string) => {
    try {
      const response = await api.post<TokenPair>('/auth/register', {
        invitation_id: invitationId,
        password,
        username,
        full_name: fullName,
      });

      setAuthTokens(response.access_token, response.refresh_token);
      
      // Set flag for entrance animation
      sessionStorage.setItem('just_authenticated', 'true');
      
      syncUserFromStorage();

      // Setup push notifications after successful registration
      setTimeout(setupPushNotifications, 1000);

      toast({
        title: 'Регистрация успешна',
        description: 'Добро пожаловать!',
      });

      return { error: null };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Неизвестная ошибка';
      toast({
        variant: 'destructive',
        title: 'Ошибка регистрации',
        description: errorMessage,
      });
      return { error: { message: errorMessage } };
    }
  };

  const signIn = async (email: string, password: string) => {
    try {
      const response = await api.post<TokenPair>('/auth/login', { email, password });
      setAuthTokens(response.access_token, response.refresh_token);
      
      // Set flag for entrance animation
      sessionStorage.setItem('just_authenticated', 'true');
      
      syncUserFromStorage();

      // Setup push notifications after successful login
      setTimeout(setupPushNotifications, 1000);

      toast({
        title: 'Вход выполнен',
        description: 'Добро пожаловать!',
      });

      return { error: null };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Неизвестная ошибка';
      toast({
        variant: 'destructive',
        title: 'Ошибка входа',
        description: errorMessage,
      });
      return { error: { message: errorMessage } };
    }
  };

  const signOut = async () => {
    try {
      clearAuthTokens();
      syncUserFromStorage();
      await api.post('/auth/logout');

      toast({
        title: 'Выход выполнен',
        description: 'До свидания!',
      });
    } catch (error) {
      console.error('Sign out error:', error);
      clearAuthTokens();
      syncUserFromStorage();
      toast({
        title: 'Выход выполнен',
        description: 'До свидания!',
      });
    }
  };

  const value = useMemo(
    () => ({
      user,
      loading,
      signUp,
      signIn,
      signOut,
    }),
    [user, loading]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuthContext = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuthContext must be used within AuthProvider');
  }
  return context;
};
