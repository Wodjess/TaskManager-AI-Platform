import { Navigate } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';
import { useUserRole } from '@/hooks/useUserRole';
import { useWorkspace } from '@/hooks/useWorkspace';
import AdminLayout from '@/components/AdminLayout';
import { AdminKPIContent } from '@/components/AdminKPIContent';

const AdminKPI = () => {
  const { user, loading: authLoading } = useAuth();
  const { isAdmin, loading: roleLoading } = useUserRole(user);
  const { currentWorkspaceId, loading: workspaceLoading } = useWorkspace();

  // Loading first to avoid premature redirects while role is resolving
  if (authLoading || roleLoading || workspaceLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
          <p className="text-muted-foreground">Загрузка...</p>
        </div>
      </div>
    );
  }

  // Authentication redirect check
  if (!user) {
    return <Navigate to="/auth" replace />;
  }

  // Redirect non-admins to their KPI page
  if (!isAdmin) {
    return <Navigate to="/kpi" replace />;
  }

  if (!currentWorkspaceId) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="text-center">
          <p className="text-muted-foreground">Workspace не найден</p>
        </div>
      </div>
    );
  }

  return (
    <AdminLayout>
      <div className="space-y-6">
        <div>
          <h1 className="text-3xl font-bold">KPI сотрудников</h1>
          <p className="text-muted-foreground">Статистика и аналитика по задачам</p>
        </div>
        <AdminKPIContent currentWorkspaceId={currentWorkspaceId} />
      </div>
    </AdminLayout>
  );
};

export default AdminKPI;
