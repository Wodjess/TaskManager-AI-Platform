import { useState, useEffect } from 'react';
import { User, Session } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';

export const useAuth = () => {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const { toast } = useToast();

  useEffect(() => {
    // Set up auth state listener FIRST
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (event, session) => {
        setSession(session);
        setUser(session?.user ?? null);
        setLoading(false);
      }
    );

    // THEN check for existing session
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
      setUser(session?.user ?? null);
      setLoading(false);
    });

    return () => subscription.unsubscribe();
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