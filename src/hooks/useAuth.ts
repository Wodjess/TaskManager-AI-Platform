import { useEffect, useState } from 'react';
import { api, clearAuthTokens, parseAccessToken, setAuthTokens } from '@/integrations/api/client';
import { useToast } from '@/hooks/use-toast';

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

export const useAuth = () => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const { toast } = useToast();

  useEffect(() => {
    const payload = parseAccessToken();
    if (payload?.sub) {
      setUser({
        id: payload.sub,
        role: payload.role,
        workspace_id: payload.workspace_id,
        is_super_admin: payload.is_super_admin,
      });
    } else {
      setUser(null);
    }
    setLoading(false);
  }, []);

  const signUp = async (
    invitationId: string,
    password: string,
    username: string,
    fullName: string
  ) => {
    try {
      const response = await api.post<TokenPair>('/auth/register', {
        invitation_id: invitationId,
        password,
        username,
        full_name: fullName,
      });

      setAuthTokens(response.access_token, response.refresh_token);
      const payload = parseAccessToken();
      setUser(
        payload
          ? {
              id: payload.sub,
              role: payload.role,
              workspace_id: payload.workspace_id,
              is_super_admin: payload.is_super_admin,
            }
          : null
      );

      toast({
        title: "Регистрация успешна",
        description: "Добро пожаловать!",
      });

      return { error: null };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Неизвестная ошибка';
      toast({
        variant: "destructive",
        title: "Ошибка регистрации",
        description: errorMessage,
      });
      return { error: { message: errorMessage } };
    }
  };

  const signIn = async (email: string, password: string) => {
    try {
      const response = await api.post<TokenPair>('/auth/login', { email, password });
      setAuthTokens(response.access_token, response.refresh_token);
      const payload = parseAccessToken();
      setUser(
        payload
          ? {
              id: payload.sub,
              role: payload.role,
              workspace_id: payload.workspace_id,
              is_super_admin: payload.is_super_admin,
            }
          : null
      );

      toast({
        title: "Вход выполнен",
        description: "Добро пожаловать!",
      });

      return { error: null };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Неизвестная ошибка';
      toast({
        variant: "destructive",
        title: "Ошибка входа",
        description: errorMessage,
      });
      return { error: { message: errorMessage } };
    }
  };

  const signOut = async () => {
    try {
      setUser(null);
      clearAuthTokens();
      await api.post('/auth/logout');

      toast({
        title: "Выход выполнен",
        description: "До свидания!",
      });
    } catch (error) {
      console.error('Sign out error:', error);
      setUser(null);
      clearAuthTokens();
      toast({
        title: "Выход выполнен",
        description: "До свидания!",
      });
    }
  };

  return {
    user,
    loading,
    signUp,
    signIn,
    signOut,
  };
};
