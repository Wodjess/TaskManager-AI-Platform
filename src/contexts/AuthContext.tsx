import { createContext, useContext, useState, useEffect, useRef, ReactNode, useCallback } from 'react';
import { User, Session } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';

interface AuthContextType {
  user: User | null;
  session: Session | null;
  loading: boolean;
  signUp: (email: string, password: string, username: string, fullName: string) => Promise<{ error: any } | { error: null }>;
  signIn: (email: string, password: string) => Promise<{ error: any } | { error: null }>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const { toast } = useToast();

  // Refs для предотвращения race conditions и token refresh loop
  const hasReceivedAuthEventRef = useRef(false);
  const lastTokenRefreshRef = useRef<number>(0);
  const tokenRefreshCountRef = useRef(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    hasReceivedAuthEventRef.current = false;
    tokenRefreshCountRef.current = 0;
    
    console.log('[AuthProvider] Setting up single auth listener');
    
    // Set up auth state listener FIRST - ЕДИНСТВЕННЫЙ listener для всего приложения
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (event, currentSession) => {
        console.log('[AuthProvider] Auth state change:', event, !!currentSession);
        
        // Debounce TOKEN_REFRESHED events - ignore duplicates within 2 seconds
        if (event === 'TOKEN_REFRESHED') {
          const now = Date.now();
          tokenRefreshCountRef.current++;
          
          if (now - lastTokenRefreshRef.current < 2000) {
            console.log('[AuthProvider] Ignoring duplicate TOKEN_REFRESHED event');
            return;
          }
          lastTokenRefreshRef.current = now;
        }
        
        // Protect against SIGNED_OUT after token refresh loop (rate limit hit)
        if (event === 'SIGNED_OUT') {
          if (tokenRefreshCountRef.current > 3) {
            // Verify if session is actually lost by checking getSession
            console.warn('[AuthProvider] Checking if SIGNED_OUT is real after token refresh loop...');
            supabase.auth.getSession().then(({ data: { session: actualSession } }) => {
              if (actualSession && isMountedRef.current) {
                console.warn('[AuthProvider] Session still valid, restoring state');
                setSession(actualSession);
                setUser(actualSession.user);
              } else if (isMountedRef.current) {
                console.log('[AuthProvider] Session actually lost');
                setSession(null);
                setUser(null);
              }
            });
            tokenRefreshCountRef.current = 0;
            return;
          }
          tokenRefreshCountRef.current = 0;
        }
        
        hasReceivedAuthEventRef.current = true;
        
        if (isMountedRef.current) {
          setSession(currentSession);
          setUser(currentSession?.user ?? null);
          setLoading(false);
        }
      }
    );

    // THEN check for existing session - but don't overwrite if already got auth event
    supabase.auth.getSession().then(({ data: { session: existingSession }, error }) => {
      if (error) {
        console.error('[AuthProvider] getSession error:', error);
      }
      console.log('[AuthProvider] getSession result:', !!existingSession, 'hasReceivedAuthEvent:', hasReceivedAuthEventRef.current);
      
      // Only use getSession result if we haven't received an auth event yet
      if (isMountedRef.current && !hasReceivedAuthEventRef.current) {
        setSession(existingSession);
        setUser(existingSession?.user ?? null);
        setLoading(false);
      }
    });

    return () => {
      console.log('[AuthProvider] Cleaning up auth listener');
      isMountedRef.current = false;
      subscription.unsubscribe();
    };
  }, []);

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
    <AuthContext.Provider value={{ user, session, loading, signUp, signIn, signOut }}>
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
