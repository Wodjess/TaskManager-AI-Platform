import { createContext, useContext, useState, useEffect, useRef, ReactNode, useCallback } from 'react';
import { User, Session } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';

interface AuthContextType {
  user: User | null;
  session: Session | null;
  loading: boolean;
  isSessionStable: boolean;
  signUp: (email: string, password: string, username: string, fullName: string) => Promise<{ error: any } | { error: null }>;
  signIn: (email: string, password: string) => Promise<{ error: any } | { error: null }>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [isSessionStable, setIsSessionStable] = useState(false);
  const { toast } = useToast();

  // Refs для предотвращения race conditions
  const hasReceivedAuthEventRef = useRef(false);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    hasReceivedAuthEventRef.current = false;
    
    console.log('[AuthProvider] Setting up auth listener (autoRefreshToken: false)');
    
    // Единственный listener для всего приложения
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (event, currentSession) => {
        console.log('[AuthProvider] Auth state change:', event, !!currentSession);
        
        // INITIAL_SESSION - сессия загружена при старте
        if (event === 'INITIAL_SESSION') {
          console.log('[AuthProvider] INITIAL_SESSION received');
          if (isMountedRef.current) {
            setIsSessionStable(true);
          }
        }
        
        // SIGNED_IN - пользователь вошёл
        if (event === 'SIGNED_IN') {
          console.log('[AuthProvider] SIGNED_IN received');
          if (isMountedRef.current) {
            setIsSessionStable(true);
          }
        }
        
        hasReceivedAuthEventRef.current = true;
        
        if (isMountedRef.current) {
          setSession(currentSession);
          setUser(currentSession?.user ?? null);
          setLoading(false);
        }
      }
    );

    // Проверяем существующую сессию
    supabase.auth.getSession().then(({ data: { session: existingSession }, error }) => {
      if (error) {
        console.error('[AuthProvider] getSession error:', error);
      }
      console.log('[AuthProvider] getSession result:', !!existingSession);
      
      if (isMountedRef.current && !hasReceivedAuthEventRef.current) {
        setSession(existingSession);
        setUser(existingSession?.user ?? null);
        setLoading(false);
        setIsSessionStable(true);
      }
    });

    return () => {
      console.log('[AuthProvider] Cleaning up auth listener');
      isMountedRef.current = false;
      subscription.unsubscribe();
    };
  }, []);

  // Проверка истечения сессии каждые 5 минут
  useEffect(() => {
    if (!session?.expires_at) return;

    const checkSessionExpiry = () => {
      if (!session?.expires_at) return;
      
      const expiresAt = session.expires_at * 1000; // в миллисекунды
      const now = Date.now();
      const msUntilExpiry = expiresAt - now;
      const hoursUntilExpiry = msUntilExpiry / (1000 * 60 * 60);
      
      console.log('[AuthProvider] Session expires in:', hoursUntilExpiry.toFixed(2), 'hours');
      
      // Предупреждение за 1 час до истечения
      if (hoursUntilExpiry <= 1 && hoursUntilExpiry > 0) {
        toast({
          title: "Сессия скоро истечёт",
          description: "Рекомендуем перелогиниться для продолжения работы",
          duration: 10000,
        });
      }
      
      // Сессия истекла - разлогиниваем
      if (hoursUntilExpiry <= 0) {
        console.log('[AuthProvider] Session expired, signing out');
        toast({
          variant: "destructive",
          title: "Сессия истекла",
          description: "Пожалуйста, войдите снова",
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

  const signUp = useCallback(async (email: string, password: string, username: string, fullName: string) => {
    try {
      const redirectUrl = `${window.location.origin}/`;
      
      const { error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: redirectUrl,
          data: {
            username,
            full_name: fullName,
          }
        }
      });

      if (error) {
        toast({
          variant: "destructive",
          title: "Ошибка регистрации",
          description: error.message,
        });
        return { error };
      }

      toast({
        title: "Регистрация успешна",
        description: "Проверьте email для подтверждения аккаунта",
      });

      return { error: null };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Неизвестная ошибка';
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: errorMessage,
      });
      return { error: { message: errorMessage } };
    }
  }, [toast]);

  const signIn = useCallback(async (email: string, password: string) => {
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (error) {
        const isEmailNotConfirmed = error.message.includes('Email not confirmed');
        toast({
          variant: "destructive",
          title: "Ошибка входа",
          description: isEmailNotConfirmed 
            ? "Пожалуйста, подтвердите ваш email перед входом. Проверьте почту."
            : error.message,
        });
        return { error };
      }

      toast({
        title: "Вход выполнен",
        description: "Добро пожаловать!",
      });

      return { error: null };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Неизвестная ошибка';
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: errorMessage,
      });
      return { error: { message: errorMessage } };
    }
  }, [toast]);

  const signOut = useCallback(async () => {
    try {
      // Очищаем состояние локально сразу
      setUser(null);
      setSession(null);
      
      // Очищаем localStorage принудительно
      localStorage.removeItem('sb-jlqkeaggabfuqzskadto-auth-token');
      
      // Вызываем signOut в Supabase
      await supabase.auth.signOut();
      
      toast({
        title: "Выход выполнен",
        description: "До свидания!",
      });
    } catch (error) {
      console.error('Sign out error:', error);
      // Даже при ошибке очищаем состояние
      setUser(null);
      setSession(null);
      localStorage.clear();
      
      toast({
        title: "Выход выполнен",
        description: "До свидания!",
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
