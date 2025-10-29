import { ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';
import { LogOut, User, ListTodo, TrendingUp, MessageSquare } from 'lucide-react';
import { cn } from '@/lib/utils';
interface UserLayoutProps {
  children: ReactNode;
  username?: string;
}
const UserLayout = ({
  children,
  username
}: UserLayoutProps) => {
  const {
    signOut
  } = useAuth();
  const navigate = useNavigate();
  const handleSignOut = async () => {
    await signOut();
    navigate('/auth');
  };
  return <div className="min-h-screen bg-background">
      <header className="border-b bg-card">
        
      </header>

      <main className="container mx-auto px-4 py-8">
        {children}
      </main>
    </div>;
};
export default UserLayout;