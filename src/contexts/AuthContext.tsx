import { createContext, useContext, useState, useEffect, useRef, ReactNode, useCallback } from 'react';
import { useToast } from '@/hooks/use-toast';
import { apiGet, apiPost, ApiError } from '@/api/client';

export interface AuthUser {
  id: string;
}

export interface AuthSession {
  user_id: string;
  session_id: string;
  expires_at: string;
}

interface AuthContextType {
  user: AuthUser | null;
  session: AuthSession | null;
  loading: boolean;
  isSessionStable: boolean;
  signUp: (userId: string, password: string) => Promise<{ error: any } | { error: null }>;
  signIn: (userId: string, password: string) => Promise<{ error: any } | { error: null }>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [session, setSession] = useState<AuthSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [isSessionStable, setIsSessionStable] = useState(false);
  const { toast } = useToast();

  // Refs для предотвращения race conditions
  const hasResolvedSessionRef = useRef(false);
  const isMountedRef = useRef(true);

  const applySession = useCallback((nextSession: AuthSession | null) => {
    setSession(nextSession);
    setUser(nextSession ? { id: nextSession.user_id } : null);
  }, []);

  const fetchSession = useCallback(async () => {
    try {
      const data = await apiGet<AuthSession>('/auth/me');
      if (isMountedRef.current) {
        applySession(data);
        setIsSessionStable(true);
      }
    } catch (error) {
      if (isMountedRef.current) {
        applySession(null);
        setIsSessionStable(true);
      }
      if (error instanceof ApiError && error.status !== 401) {
        console.error('[AuthProvider] getSession error:', error);
      }
    } finally {
      if (isMountedRef.current) {
        setLoading(false);
        hasResolvedSessionRef.current = true;
      }
    }
  }, [applySession]);

  useEffect(() => {
    isMountedRef.current = true;
    if (!hasResolvedSessionRef.current) {
      fetchSession();
    }

    return () => {
      isMountedRef.current = false;
    };
  }, [fetchSession]);

  // Проверка истечения сессии каждые 5 минут
  useEffect(() => {
    if (!session?.expires_at) return;

    const checkSessionExpiry = () => {
      if (!session?.expires_at) return;

      const expiresAt = new Date(session.expires_at).getTime();
      const now = Date.now();
      const msUntilExpiry = expiresAt - now;
      const hoursUntilExpiry = msUntilExpiry / (1000 * 60 * 60);

      console.log('[AuthProvider] Session expires in:', hoursUntilExpiry.toFixed(2), 'hours');

      // Предупреждение за 1 час до истечения
      if (hoursUntilExpiry <= 1 && hoursUntilExpiry > 0) {
        toast({
          title: 'Сессия скоро истечёт',
          description: 'Рекомендуем перелогиниться для продолжения работы',
          duration: 10000,
        });
      }

      // Сессия истекла - разлогиниваем
      if (hoursUntilExpiry <= 0) {
        console.log('[AuthProvider] Session expired, signing out');
        toast({
          variant: 'destructive',
          title: 'Сессия истекла',
          description: 'Пожалуйста, войдите снова',
        });
        signOut();
      }
    };

    // Проверяем сразу при монтировании
    checkSessionExpiry();

    // Затем каждые 5 минут
    const interval = setInterval(checkSessionExpiry, 5 * 60 * 1000);

    return () => clearInterval(interval);
  }, [session?.expires_at, toast]);

  const resolveAuthErrorMessage = useCallback((error: unknown) => {
    if (error instanceof ApiError) {
      const details = error.details;
      if (typeof details === 'string' && details.trim().length > 0) {
        return details;
      }
      if (details && typeof details === 'object') {
        if ('detail' in details) {
          const detail = (details as { detail?: unknown }).detail;
          if (typeof detail === 'string' && detail.trim().length > 0) {
            return detail;
          }
          if (Array.isArray(detail) && detail.length > 0) {
            const firstError = detail[0];
            if (firstError && typeof firstError === 'object' && 'msg' in firstError) {
              const message = (firstError as { msg?: unknown }).msg;
              if (typeof message === 'string' && message.trim().length > 0) {
                return message;
              }
            }
          }
        }
        if ('error' in details) {
          const errorDetail = (details as { error?: { message?: unknown } }).error;
          if (errorDetail && typeof errorDetail.message === 'string' && errorDetail.message.trim().length > 0) {
            return errorDetail.message;
          }
        }
      }
      return error.message;
    }
    if (error instanceof Error) {
      return error.message;
    }
    return 'Неизвестная ошибка';
  }, []);

  const signUp = useCallback(async (userId: string, password: string) => {
    try {
      const data = await apiPost<AuthSession>('/auth/register', { user_id: userId, password });
      applySession(data);
      setIsSessionStable(true);

      toast({
        title: 'Регистрация выполнена',
        description: 'Добро пожаловать!',
      });

      return { error: null };
    } catch (error) {
      const errorMessage = resolveAuthErrorMessage(error);
      toast({
        variant: 'destructive',
        title: 'Ошибка регистрации',
        description: errorMessage,
      });
      return { error: { message: errorMessage } };
    }
  }, [applySession, resolveAuthErrorMessage, toast]);

  const signIn = useCallback(async (userId: string, password: string) => {
    try {
      const data = await apiPost<AuthSession>('/auth/login', { user_id: userId, password });
      applySession(data);
      setIsSessionStable(true);

      toast({
        title: 'Вход выполнен',
        description: 'Добро пожаловать!',
      });

      return { error: null };
    } catch (error) {
      const errorMessage = resolveAuthErrorMessage(error);
      toast({
        variant: 'destructive',
        title: 'Ошибка входа',
        description: errorMessage,
      });
      return { error: { message: errorMessage } };
    }
  }, [applySession, resolveAuthErrorMessage, toast]);

  const signOut = useCallback(async () => {
    try {
      await apiPost('/auth/logout');
    } catch (error) {
      console.error('Sign out error:', error);
    } finally {
      setUser(null);
      setSession(null);

      toast({
        title: 'Выход выполнен',
        description: 'До свидания!',
      });
    }
  }, [toast]);

  return (
    <AuthContext.Provider value={{ user, session, loading, isSessionStable, signUp, signIn, signOut }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
