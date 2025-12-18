import { ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';
import { LogOut, User, ListTodo, TrendingUp, MessageSquare, GitBranch } from 'lucide-react';
import { cn } from '@/lib/utils';
import WorkspaceSwitcher from '@/components/WorkspaceSwitcher';

interface UserLayoutProps {
  children: ReactNode;
  username?: string;
}

const UserLayout = ({ children, username }: UserLayoutProps) => {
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
            <div className="flex items-center gap-6">
              <div className="flex items-center gap-2">
                <User className="w-6 h-6" />
                <span className="font-semibold">SwiftTask</span>
              </div>
              
              <nav className="flex items-center gap-1">
                <NavLink
                  to="/"
                  end
                  className={({ isActive }) =>
                    cn(
                      "flex items-center gap-2 px-4 py-2 rounded-md transition-all border-2",
                      isActive
                        ? "border-primary text-primary"
                        : "border-transparent text-muted-foreground hover:border-muted hover:text-foreground"
                    )
                  }
                >
                  <ListTodo className="w-4 h-4" />
                  Задачи
                </NavLink>
                <NavLink
                  to="/kpi"
                  className={({ isActive }) =>
                    cn(
                      "flex items-center gap-2 px-4 py-2 rounded-md transition-all border-2",
                      isActive
                        ? "border-primary text-primary"
                        : "border-transparent text-muted-foreground hover:border-muted hover:text-foreground"
                    )
                  }
                >
                  <TrendingUp className="w-4 h-4" />
                  KPI
                </NavLink>
                <NavLink
                  to="/knowledge"
                  className={({ isActive }) =>
                    cn(
                      "flex items-center gap-2 px-4 py-2 rounded-md transition-all border-2",
                      isActive
                        ? "border-primary text-primary"
                        : "border-transparent text-muted-foreground hover:border-muted hover:text-foreground"
                    )
                  }
                >
                  <MessageSquare className="w-4 h-4" />
                  Методичка
                </NavLink>
                <a
                  href="https://git.swifttask.ru/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2 px-4 py-2 rounded-md transition-all border-2 border-transparent text-muted-foreground hover:border-muted hover:text-foreground"
                >
                  <GitBranch className="w-4 h-4" />
                  Git
                </a>
              </nav>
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
