import { useState, useEffect } from 'react';
import { Navigate } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useUserRole } from '@/hooks/useUserRole';
import AdminPanel from '@/components/AdminPanel';
import AdminLayout from '@/components/AdminLayout';
import UserLayout from '@/components/UserLayout';
import Tasks from './Tasks';

const Index = () => {
  console.log('Index component rendering...');
  const { user, loading: authLoading } = useAuth();
  const { isAdmin, loading: roleLoading } = useUserRole();
  const [profile, setProfile] = useState<any>(null);

  console.log('Auth state:', {
    user: !!user,
    authLoading,
    isAdmin,
    roleLoading
  });

  const fetchUserProfile = async () => {
    if (!user) return;
    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('*')
        .eq('user_id', user.id)
        .single();

      if (error) throw error;
      setProfile(data);
    } catch (error) {
      console.error('Error fetching profile:', error);
    }
  };

  useEffect(() => {
    if (user) {
      fetchUserProfile();
    }
  }, [user]);

  // Authentication redirect check
  if (!authLoading && !user) {
    console.log('Redirecting to auth...');
    return <Navigate to="/auth" replace />;
  }

  if (authLoading || roleLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
          <p className="text-muted-foreground">Загрузка...</p>
        </div>
      </div>
    );
  }

  if (isAdmin) {
    return (
      <AdminLayout username={profile?.username}>
        <AdminPanel />
      </AdminLayout>
    );
  }

  return (
    <UserLayout username={profile?.username}>
      <Tasks />
    </UserLayout>
  );
};

export default Index;
