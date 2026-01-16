import { useState, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ListTodo, TrendingUp, MessageSquare } from 'lucide-react';
import { TabsNavigation, TabsContent, Tab } from './AnimatedTabs';
import Tasks from '@/pages/Tasks';
import UserKPIContent from './UserKPIContent';
import UserKnowledgeContent from './UserKnowledgeContent';
import UserLayout from './UserLayout';
import { useAuth } from '@/hooks/useAuth';
import { useUserRole } from '@/hooks/useUserRole';
import { api } from '@/integrations/api/client';

const tabs: Tab[] = [
  { id: 'tasks', label: 'Задачи', icon: <ListTodo className="w-4 h-4" /> },
  { id: 'kpi', label: 'KPI', icon: <TrendingUp className="w-4 h-4" /> },
  { id: 'knowledge', label: 'Методичка', icon: <MessageSquare className="w-4 h-4" /> },
];

const tabToPath: Record<string, string> = {
  tasks: '/',
  kpi: '/kpi',
  knowledge: '/knowledge',
};

const pathToTab: Record<string, string> = {
  '/': 'tasks',
  '/kpi': 'kpi',
  '/knowledge': 'knowledge',
};

interface UserDashboardProps {
  username?: string;
}

const UserDashboard = ({ username }: UserDashboardProps) => {
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { isAdmin } = useUserRole(user);
  
  // Determine initial tab from URL
  const getInitialTab = () => {
    return pathToTab[location.pathname] || 'tasks';
  };
  
  const [activeTab, setActiveTab] = useState(getInitialTab);
  const [profile, setProfile] = useState<any>(null);

  // Fetch user profile for KPI
  useEffect(() => {
    const fetchProfile = async () => {
      if (user) {
        try {
          const profileData = await api.get('/profiles/me');
          setProfile(profileData);
        } catch (error) {
          console.error('Error fetching profile:', error);
        }
      }
    };
    fetchProfile();
  }, [user]);

  // Sync URL when tab changes
  const handleTabChange = (tabId: string) => {
    setActiveTab(tabId);
    const newPath = tabToPath[tabId];
    if (newPath && location.pathname !== newPath) {
      navigate(newPath, { replace: true });
    }
  };

  // Update tab when navigating via browser back/forward
  useEffect(() => {
    const newTab = pathToTab[location.pathname];
    if (newTab && newTab !== activeTab) {
      setActiveTab(newTab);
    }
  }, [location.pathname]);

  const tabsNav = (
    <TabsNavigation
      tabs={tabs}
      activeTab={activeTab}
      onTabChange={handleTabChange}
    />
  );

  return (
    <UserLayout username={username} tabsNavigation={tabsNav}>
      <TabsContent tabs={tabs} activeTab={activeTab}>
        {/* Tasks */}
        <div>
          <Tasks />
        </div>

        {/* KPI */}
        <div>
          <UserKPIContent profile={profile} isAdmin={isAdmin} />
        </div>

        {/* Knowledge Base */}
        <div>
          <UserKnowledgeContent isAdmin={isAdmin} />
        </div>
      </TabsContent>
    </UserLayout>
  );
};

export default UserDashboard;
