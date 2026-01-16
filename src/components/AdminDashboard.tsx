import { useState, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ListTodo, TrendingUp, Settings } from 'lucide-react';
import { TabsNavigation, TabsContent, Tab } from './AnimatedTabs';
import AdminPanel from './AdminPanel';
import { AdminKPIContent } from './AdminKPIContent';
import AdminExtraContent from './AdminExtraContent';
import AdminLayout from './AdminLayout';
import { useWorkspace } from '@/hooks/useWorkspace';

const tabs: Tab[] = [
  { id: 'tasks', label: 'Задачи', icon: <ListTodo className="w-4 h-4" /> },
  { id: 'kpi', label: 'KPI', icon: <TrendingUp className="w-4 h-4" /> },
  { id: 'extra', label: 'Дополнительно', icon: <Settings className="w-4 h-4" /> },
];

const tabToPath: Record<string, string> = {
  tasks: '/',
  kpi: '/admin/kpi',
  extra: '/admin/extra',
};

const pathToTab: Record<string, string> = {
  '/': 'tasks',
  '/admin/kpi': 'kpi',
  '/admin/extra': 'extra',
};

const AdminDashboard = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { currentWorkspaceId, loading: workspaceLoading } = useWorkspace();
  
  // Determine initial tab from URL
  const getInitialTab = () => {
    return pathToTab[location.pathname] || 'tasks';
  };
  
  const [activeTab, setActiveTab] = useState(getInitialTab);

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

  if (workspaceLoading) {
    return (
      <AdminLayout>
        <div className="flex items-center justify-center py-12">
          <div className="text-center">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
            <p className="text-muted-foreground">Загрузка...</p>
          </div>
        </div>
      </AdminLayout>
    );
  }

  if (!currentWorkspaceId) {
    return (
      <AdminLayout>
        <div className="flex items-center justify-center py-12">
          <div className="text-center">
            <p className="text-muted-foreground">Workspace не найден</p>
          </div>
        </div>
      </AdminLayout>
    );
  }

  const tabsNav = (
    <TabsNavigation
      tabs={tabs}
      activeTab={activeTab}
      onTabChange={handleTabChange}
    />
  );

  return (
    <AdminLayout tabsNavigation={tabsNav}>
      <TabsContent tabs={tabs} activeTab={activeTab}>
        {/* Tasks Panel */}
        <div>
          <AdminPanel />
        </div>

        {/* KPI Panel */}
        <div>
          <AdminKPIContent currentWorkspaceId={currentWorkspaceId} />
        </div>

        {/* Extra Panel */}
        <div>
          <AdminExtraContent currentWorkspaceId={currentWorkspaceId} />
        </div>
      </TabsContent>
    </AdminLayout>
  );
};

export default AdminDashboard;
