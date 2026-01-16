import { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';
import { LogOut, User } from 'lucide-react';
import WorkspaceSwitcher from '@/components/WorkspaceSwitcher';

interface UserLayoutProps {
  children: ReactNode;
  username?: string;
  tabsNavigation?: ReactNode;
}

const UserLayout = ({ children, username, tabsNavigation }: UserLayoutProps) => {
  const { signOut } = useAuth();
  const navigate = useNavigate();

  const handleSignOut = async () => {
    await signOut();
    navigate('/auth');
  };

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b bg-card">
        <div className="container mx-auto px-4 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <User className="w-6 h-6" />
              <span className="font-semibold">SwiftTask</span>
            </div>

            <div className="flex items-center gap-4">
              <WorkspaceSwitcher />
              {username && (
                <span className="text-sm text-muted-foreground">
                  Добро пожаловать, {username}!
                </span>
              )}
              <Button variant="outline" onClick={handleSignOut}>
                <LogOut className="w-4 h-4 mr-2" />
                Выйти
              </Button>
            </div>
          </div>
          
          {/* Tabs navigation in header */}
          {tabsNavigation && (
            <div className="mt-4">
              {tabsNavigation}
            </div>
          )}
        </div>
      </header>

      <main className="container mx-auto px-4 py-8">
        {children}
      </main>
    </div>
  );
};

export default UserLayout;
