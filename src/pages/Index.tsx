import { useState, useEffect } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useUserRole } from '@/hooks/useUserRole';
import AdminPanel from '@/components/AdminPanel';
import SuperAdminPanel from '@/components/SuperAdminPanel';
import UserLayout from '@/components/UserLayout';
import Tasks from './Tasks';
import { LogOut, User, Shield } from 'lucide-react';

const Index = () => {
  console.log('Index component rendering...');
  const { user, loading: authLoading, signOut, isSessionStable } = useAuth();
  const { isAdmin, isSuperAdmin, loading: roleLoading } = useUserRole(user);
  const [profile, setProfile] = useState<any>(null);
  const [initialCheckDone, setInitialCheckDone] = useState(false);
  const navigate = useNavigate();
  
  const handleSignOut = async () => {
    await signOut();
    navigate('/auth');
  };

  console.log('Auth state:', {
    user: !!user,
    authLoading,
    isAdmin,
    isSuperAdmin,
    roleLoading,
    initialCheckDone,
    isSessionStable
  });

  // Delay initial auth check to allow session to be established
  useEffect(() => {
    const timer = setTimeout(() => {
      console.log('Initial check timer completed');
      setInitialCheckDone(true);
    }, 500);
    return () => clearTimeout(timer);
  }, []);

  const fetchUserProfile = async () => {
    if (!user) return;
    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('*')
        .eq('user_id', user.id)
        .maybeSingle();

      if (error && error.code !== 'PGRST116') throw error;
      setProfile(data);
    } catch (error) {
      console.error('Error fetching profile:', error);
      setProfile(null);
    }
  };

  // Wait for session to be stable before fetching profile
  useEffect(() => {
    if (user && isSessionStable) {
      fetchUserProfile();
    }
  }, [user, isSessionStable]);

  // Authentication redirect check - only after initial delay
  if (!authLoading && !user && initialCheckDone) {
    console.log('Redirecting to auth after initial check...');
    return <Navigate to="/auth" replace />;
  }

  if (authLoading || roleLoading || !isSessionStable) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
          <p className="text-muted-foreground">
            {!isSessionStable ? 'Стабилизация сессии...' : 'Загрузка...'}
          </p>
        </div>
      </div>
    );
  }

  // Super Admin view
  if (isSuperAdmin) {
    return (
      <div className="min-h-screen bg-background">
        <header className="border-b bg-card">
          <div className="container mx-auto px-4 py-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Shield className="w-6 h-6 text-destructive" />
                <span className="font-semibold">SwiftTask</span>
                <span className="text-xs text-destructive font-medium">SUPER ADMIN</span>
              </div>
              <Button variant="outline" onClick={handleSignOut}>
                <LogOut className="w-4 h-4 mr-2" />
                Выйти
              </Button>
            </div>
          </div>
        </header>
        <main className="container mx-auto px-4 py-8">
          <SuperAdminPanel />
        </main>
      </div>
    );
  }

  // Regular Admin view
  if (isAdmin) {
    return (
      <div className="min-h-screen bg-background">
        <header className="border-b bg-card">
          <div className="container mx-auto px-4 py-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <User className="w-6 h-6" />
                <span className="font-semibold">SwiftTask</span>
              </div>
              <Button variant="outline" onClick={handleSignOut}>
                <LogOut className="w-4 h-4 mr-2" />
                Выйти
              </Button>
            </div>
          </div>
        </header>
        <main className="container mx-auto px-4 py-8">
          <AdminPanel />
        </main>
      </div>
    );
  }

  return (
    <UserLayout username={profile?.username}>
      <Tasks />
    </UserLayout>
  );
};

export default Index;
