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

  // Refs для предотвращения race conditions и token refresh loop
  const hasReceivedAuthEventRef = useRef(false);
  const lastTokenRefreshRef = useRef<number>(0);
  const tokenRefreshCountRef = useRef(0);
  const isMountedRef = useRef(true);
  const isRecoveringFromRateLimitRef = useRef(false);
  const rateLimitRecoveryTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    hasReceivedAuthEventRef.current = false;
    tokenRefreshCountRef.current = 0;
    isRecoveringFromRateLimitRef.current = false;
    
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
        
        // On INITIAL_SESSION - this fires when there's an existing session on mount
        if (event === 'INITIAL_SESSION') {
          console.log('[AuthProvider] INITIAL_SESSION received, session is now stable');
          if (isMountedRef.current) {
            setIsSessionStable(true);
          }
        }
        
        // On SIGNED_IN - clear recovery mode and mark session as stable
        if (event === 'SIGNED_IN') {
          console.log('[AuthProvider] SIGNED_IN received, clearing recovery mode, session is now stable');
          isRecoveringFromRateLimitRef.current = false;
          tokenRefreshCountRef.current = 0;
          if (rateLimitRecoveryTimeoutRef.current) {
            clearTimeout(rateLimitRecoveryTimeoutRef.current);
            rateLimitRecoveryTimeoutRef.current = null;
          }
          // Mark session as stable after successful sign in
          if (isMountedRef.current) {
            setIsSessionStable(true);
          }
        }
        
        // Protect against SIGNED_OUT after token refresh loop (rate limit hit)
        if (event === 'SIGNED_OUT') {
          // If we're recovering from rate limit, ignore ALL SIGNED_OUT events
          if (isRecoveringFromRateLimitRef.current) {
            console.warn('[AuthProvider] Ignoring SIGNED_OUT during rate limit recovery');
            return;
          }
          
          if (tokenRefreshCountRef.current > 3) {
            console.warn('[AuthProvider] Rate limit detected, entering recovery mode for 5 seconds');
            isRecoveringFromRateLimitRef.current = true;
            
            // Mark session as unstable during rate limit recovery
            if (isMountedRef.current) {
              setIsSessionStable(false);
            }
            
            // Clear any existing timeout
            if (rateLimitRecoveryTimeoutRef.current) {
              clearTimeout(rateLimitRecoveryTimeoutRef.current);
            }
            
            // Exit recovery mode after 5 seconds and restore stability
            rateLimitRecoveryTimeoutRef.current = window.setTimeout(() => {
              isRecoveringFromRateLimitRef.current = false;
              console.log('[AuthProvider] Exited rate limit recovery mode, session is now stable');
              if (isMountedRef.current) {
                setIsSessionStable(true);
              }
            }, 5000);
            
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
        // ALWAYS mark session as stable after initial check (even if no session)
        setIsSessionStable(true);
      }
    });

    return () => {
      console.log('[AuthProvider] Cleaning up auth listener');
      isMountedRef.current = false;
      if (rateLimitRecoveryTimeoutRef.current) {
        clearTimeout(rateLimitRecoveryTimeoutRef.current);
      }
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
