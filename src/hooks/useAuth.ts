import { useState, useEffect, useRef } from 'react';
import { User, Session } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';

export const useAuth = () => {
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
    
    // Set up auth state listener FIRST
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (event, currentSession) => {
        console.log('Auth state change:', event, !!currentSession);
        
        // Debounce TOKEN_REFRESHED events - ignore duplicates within 2 seconds
        if (event === 'TOKEN_REFRESHED') {
          const now = Date.now();
          tokenRefreshCountRef.current++;
          
          if (now - lastTokenRefreshRef.current < 2000) {
            console.log('Ignoring duplicate TOKEN_REFRESHED event');
            return;
          }
          lastTokenRefreshRef.current = now;
        }
        
        // Protect against SIGNED_OUT after token refresh loop (rate limit hit)
        if (event === 'SIGNED_OUT') {
          if (tokenRefreshCountRef.current > 3) {
            console.warn('Ignoring SIGNED_OUT after token refresh loop - likely rate limit issue');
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
        console.error('getSession error:', error);
      }
      console.log('getSession result:', !!existingSession, 'hasReceivedAuthEvent:', hasReceivedAuthEventRef.current);
      
      // Only use getSession result if we haven't received an auth event yet
      if (isMountedRef.current && !hasReceivedAuthEventRef.current) {
        setSession(existingSession);
        setUser(existingSession?.user ?? null);
        setLoading(false);
      }
    });

    return () => {
      isMountedRef.current = false;
      subscription.unsubscribe();
    };
  }, []);

  const signUp = async (email: string, password: string, username: string, fullName: string) => {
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
  };

  const signIn = async (email: string, password: string) => {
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
  };

  const signOut = async () => {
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
  };

  return {
    user,
    session,
    loading,
    signUp,
    signIn,
    signOut,
  };
};