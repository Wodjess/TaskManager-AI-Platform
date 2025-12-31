import { AuthUser, useAuthContext } from '@/context/AuthContext';

export type { AuthUser };

export const useAuth = () => {
  return useAuthContext();
};
