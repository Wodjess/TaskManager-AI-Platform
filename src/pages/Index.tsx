import { useState, useEffect } from 'react';
import { Navigate, useNavigate, useLocation } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { api } from '@/integrations/api/client';
import { useAuth } from '@/hooks/useAuth';
import { useUserRole } from '@/hooks/useUserRole';
import AdminLayout from '@/components/AdminLayout';
import AdminDashboard from '@/components/AdminDashboard';
import SuperAdminPanel from '@/components/SuperAdminPanel';
import UserLayout from '@/components/UserLayout';
import UserDashboard from '@/components/UserDashboard';
import { LogOut, Shield } from 'lucide-react';

const adminPathToTab: Record<string, string> = {
  '/': 'tasks',
  '/admin/kpi': 'kpi',
  '/admin/extra': 'extra',
};

const adminTabToPath: Record<string, string> = {
  tasks: '/',
  kpi: '/admin/kpi',
  extra: '/admin/extra',
};

const userPathToTab: Record<string, string> = {
  '/': 'tasks',
  '/kpi': 'kpi',
  '/knowledge': 'knowledge',
};

const userTabToPath: Record<string, string> = {
  tasks: '/',
  kpi: '/kpi',
  knowledge: '/knowledge',
};

const Index = () => {
  const { user, loading: authLoading, signOut } = useAuth();
  const { isAdmin, isSuperAdmin, loading: roleLoading } = useUserRole(user);
  const [profile, setProfile] = useState<any>(null);
  const navigate = useNavigate();
  const location = useLocation();
  const [isEntering, setIsEntering] = useState(true);
  
  // Tab state for admin
  const [adminTab, setAdminTab] = useState(() => adminPathToTab[location.pathname] || 'tasks');
  // Tab state for user
  const [userTab, setUserTab] = useState(() => userPathToTab[location.pathname] || 'tasks');

  // Remove entering animation after it completes
  useEffect(() => {
    const timer = setTimeout(() => setIsEntering(false), 500);
    return () => clearTimeout(timer);
  }, []);
  
  const handleSignOut = async () => {
    await signOut();
    navigate('/auth');
  };

  const handleAdminTabChange = (tabId: string) => {
    setAdminTab(tabId);
    const newPath = adminTabToPath[tabId];
    if (newPath) {
      window.history.replaceState(null, '', newPath);
    }
  };

  const handleUserTabChange = (tabId: string) => {
    setUserTab(tabId);
    const newPath = userTabToPath[tabId];
    if (newPath) {
      window.history.replaceState(null, '', newPath);
    }
  };

  // Sync tabs with browser back/forward
  useEffect(() => {
    const adminNewTab = adminPathToTab[location.pathname];
    if (adminNewTab && adminNewTab !== adminTab) {
      setAdminTab(adminNewTab);
    }
    const userNewTab = userPathToTab[location.pathname];
    if (userNewTab && userNewTab !== userTab) {
      setUserTab(userNewTab);
    }
  }, [location.pathname]);

  const fetchUserProfile = async () => {
    if (!user) return;
    try {
      const profile = await api.get('/profiles/me');
      setProfile(profile);
    } catch (error) {
      console.error('Error fetching profile:', error);
    }
  };

  useEffect(() => {
    if (user) {
      fetchUserProfile();
    }
  }, [user]);

  if (!authLoading && !user) {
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

  // Super Admin view
  if (isSuperAdmin) {
    return (
      <div className={`min-h-screen bg-background ${isEntering ? 'animate-page-slide-in' : ''}`}>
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

  // Admin view with animated tabs
  if (isAdmin) {
    return (
      <div className={isEntering ? 'animate-page-slide-in' : ''}>
        <AdminLayout activeTab={adminTab} onTabChange={handleAdminTabChange}>
          <AdminDashboard activeTab={adminTab} />
        </AdminLayout>
      </div>
    );
  }

  // User view with animated tabs
  return (
    <div className={isEntering ? 'animate-page-slide-in' : ''}>
      <UserLayout username={profile?.username} activeTab={userTab} onTabChange={handleUserTabChange}>
        <UserDashboard activeTab={userTab} />
      </UserLayout>
    </div>
  );
};

export default Index;
