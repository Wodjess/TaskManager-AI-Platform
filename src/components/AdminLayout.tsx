import { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';
import { LogOut, User, ListTodo, TrendingUp, Settings, Sparkles } from 'lucide-react';
import WorkspaceSwitcher from '@/components/WorkspaceSwitcher';
import TabNavigation from '@/components/TabNavigation';
import PwaInstallBanner from '@/components/PwaInstallBanner';

const tabs = [
  { id: 'tasks', label: 'Задачи', icon: <ListTodo className="w-4 h-4" /> },
  { id: 'kpi', label: 'KPI', icon: <TrendingUp className="w-4 h-4" /> },
  { id: 'creation', label: 'Creation Space', icon: <Sparkles className="w-4 h-4" /> },
  { id: 'extra', label: 'Дополнительно', icon: <Settings className="w-4 h-4" /> },
];

interface AdminLayoutProps {
  children: ReactNode;
  activeTab: string;
  onTabChange: (tabId: string) => void;
}

const AdminLayout = ({ children, activeTab, onTabChange }: AdminLayoutProps) => {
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
              <Button variant="outline" onClick={handleSignOut}>
                <LogOut className="w-4 h-4 mr-2" />
                Выйти
              </Button>
            </div>
          </div>
        </div>
      </header>

      <PwaInstallBanner />

      <main className="container mx-auto px-4 py-8">
        {children}
      </main>
    </div>
  );
};

export default AdminLayout;
