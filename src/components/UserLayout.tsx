import { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';
import { LogOut, User, ListTodo, BarChart3, BookOpen } from 'lucide-react';
import WorkspaceSwitcher from '@/components/WorkspaceSwitcher';
import TabNavigation from '@/components/TabNavigation';

const tabs = [
  { id: 'tasks', label: 'Задачи', icon: <ListTodo className="w-4 h-4" /> },
  { id: 'kpi', label: 'KPI', icon: <BarChart3 className="w-4 h-4" /> },
  { id: 'knowledge', label: 'Методичка', icon: <BookOpen className="w-4 h-4" /> },
];

interface UserLayoutProps {
  children: ReactNode;
  username?: string;
  activeTab: string;
  onTabChange: (tabId: string) => void;
}

const UserLayout = ({ children, username, activeTab, onTabChange }: UserLayoutProps) => {
  const { signOut } = useAuth();
  const navigate = useNavigate();

  const handleSignOut = async () => {
    await signOut();
    navigate('/auth');
  };

  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-50 border-b bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/80">
        <div className="container mx-auto px-4 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-6">
              <div className="flex items-center gap-2">
                <User className="w-6 h-6" />
                <span className="font-semibold">SwiftTask</span>
              </div>
              
              <TabNavigation 
                tabs={tabs} 
                activeTab={activeTab} 
                onTabChange={onTabChange} 
              />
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
        </div>
      </header>

      <main className="container mx-auto px-4 py-8">
        {children}
      </main>
    </div>
  );
};

export default UserLayout;
