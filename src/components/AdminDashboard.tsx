import { useWorkspace } from '@/hooks/useWorkspace';
import AdminPanel from './AdminPanel';
import { AdminKPIContent } from './AdminKPIContent';
import AdminExtraContent from './AdminExtraContent';
import TabContent from './TabContent';

const tabToIndex: Record<string, number> = {
  tasks: 0,
  kpi: 1,
  extra: 2,
};

interface AdminDashboardProps {
  activeTab: string;
}

const AdminDashboard = ({ activeTab }: AdminDashboardProps) => {
  const { currentWorkspaceId, loading: workspaceLoading } = useWorkspace();
  
  const activeIndex = tabToIndex[activeTab] ?? 0;

  if (workspaceLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
          <p className="text-muted-foreground">Загрузка...</p>
        </div>
      </div>
    );
  }

  if (!currentWorkspaceId) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-center">
          <p className="text-muted-foreground">Workspace не найден</p>
        </div>
      </div>
    );
  }

  return (
    <TabContent activeIndex={activeIndex}>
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
    </TabContent>
  );
};

export default AdminDashboard;
