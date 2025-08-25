import { useState, useEffect } from 'react';
import { Navigate } from 'react-router-dom';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useUserRole } from '@/hooks/useUserRole';
import { useToast } from '@/hooks/use-toast';
import TaskCard from '@/components/TaskCard';
import AdminPanel from '@/components/AdminPanel';
import Navigation from '@/components/Navigation';
import { LogOut, User } from 'lucide-react';

interface Task {
  id: string;
  title: string;
  description?: string;
  status: 'pending' | 'in_progress' | 'completed';
  priority: number;
  deadline?: string;
  created_at: string;
  assigned_to?: string;
  profiles?: {
    username: string;
    full_name: string;
  };
}

const Index = () => {
  console.log('Index component rendering...');
  
  const { user, loading: authLoading, signOut } = useAuth();
  const { isAdmin, loading: roleLoading } = useUserRole();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [profile, setProfile] = useState<any>(null);
  const [currentView, setCurrentView] = useState<'dashboard' | 'admin'>('dashboard');
  const { toast } = useToast();

  console.log('Auth state:', { user: !!user, authLoading, isAdmin, roleLoading });

  const fetchUserProfile = async () => {
    if (!user) return;

    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('*')
        .eq('user_id', user.id)
        .single();

      if (error) throw error;
      setProfile(data);
    } catch (error) {
      console.error('Error fetching profile:', error);
    }
  };

  const fetchUserTasks = async () => {
    if (!user) return;

    try {
      const { data, error } = await supabase
        .from('tasks')
        .select(`
          id,
          title,
          description,
          status,
          priority,
          deadline,
          created_at,
          assigned_to
        `)
        .eq('assigned_to', user.id)
        .order('priority', { ascending: false })
        .order('created_at', { ascending: false });

      if (error) throw error;

      // Get profiles for assigned users (though it should be current user)
      const tasksWithProfiles = await Promise.all(
        (data || []).map(async (task) => {
          if (task.assigned_to) {
            const { data: profile } = await supabase
              .from('profiles')
              .select('username, full_name')
              .eq('user_id', task.assigned_to)
              .single();
            
            return {
              ...task,
              profiles: profile,
            };
          }
          return task;
        })
      );

      setTasks(tasksWithProfiles as Task[]);
    } catch (error) {
      console.error('Error fetching tasks:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось загрузить задачи",
      });
    }
  };

  // useEffect after function definitions
  useEffect(() => {
    if (user) {
      fetchUserProfile();
      if (!isAdmin || currentView === 'dashboard') {
        fetchUserTasks();
      }
    }
  }, [user, isAdmin, currentView]);

  const handleStatusChange = async (taskId: string, newStatus: 'pending' | 'in_progress' | 'completed') => {
    try {
      const updateData: any = { status: newStatus };
      // Убираем completed_at, так как эта колонка существует, но обновляется автоматически

      const { error } = await supabase
        .from('tasks')
        .update(updateData)
        .eq('id', taskId);

      if (error) throw error;

      // Update local state
      setTasks(tasks.map(task => 
        task.id === taskId 
          ? { ...task, status: newStatus }
          : task
      ));

      toast({
        title: "Статус обновлен",
        description: `Задача переведена в статус: ${
          newStatus === 'completed' ? 'Выполнено' :
          newStatus === 'in_progress' ? 'В работе' : 'Ожидает'
        }`,
      });
    } catch (error) {
      console.error('Error updating task status:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось обновить статус задачи",
      });
    }
  };

  // Authentication redirect check - AFTER all hooks have been called
  if (!authLoading && !user) {
    console.log('Redirecting to auth...');
    return <Navigate to="/auth" replace />;
  }

  if (authLoading || roleLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="text-center">
          <div className="w-8 h-8 bg-primary rounded-lg mx-auto mb-4 animate-pulse"></div>
          <p className="text-muted-foreground">Загрузка...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background flex">
      {/* Navigation Sidebar */}
      <Navigation 
        currentView={currentView}
        onViewChange={setCurrentView}
        isAdmin={isAdmin || false}
      />

      {/* Main Content */}
      <div className="flex-1 overflow-auto">
        <div className="p-6 max-w-7xl mx-auto">
          {currentView === 'admin' && isAdmin ? (
            <AdminPanel />
          ) : (
            <div className="space-y-6">
              {/* Welcome Header */}
              <div className="mb-8">
                <h1 className="text-3xl font-bold text-foreground mb-2">
                  Добро пожаловать{profile?.username ? `, ${profile.username}` : ''}!
                </h1>
                <p className="text-muted-foreground">
                  Управляйте своими задачами и отслеживайте прогресс
                </p>
              </div>

              {/* Task Statistics */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
                <Card className="bg-card border-border">
                  <CardHeader className="pb-3">
                    <CardTitle className="text-sm font-medium text-card-foreground">Всего задач</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-bold text-card-foreground">{tasks.length}</div>
                  </CardContent>
                </Card>
                <Card className="bg-card border-border">
                  <CardHeader className="pb-3">
                    <CardTitle className="text-sm font-medium text-card-foreground">В работе</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-bold text-primary">
                      {tasks.filter(t => t.status === 'in_progress').length}
                    </div>
                  </CardContent>
                </Card>
                <Card className="bg-card border-border">
                  <CardHeader className="pb-3">
                    <CardTitle className="text-sm font-medium text-card-foreground">Выполнено</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-bold text-emerald-500">
                      {tasks.filter(t => t.status === 'completed').length}
                    </div>
                  </CardContent>
                </Card>
              </div>

              {/* Tasks List */}
              <Card className="bg-card border-border">
                <CardHeader>
                  <CardTitle className="text-card-foreground">Мои задачи</CardTitle>
                  <CardDescription>
                    Список задач, назначенных вам
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="space-y-4">
                    {tasks.length === 0 ? (
                      <div className="text-center py-12">
                        <div className="w-16 h-16 bg-muted rounded-full flex items-center justify-center mx-auto mb-4">
                          <span className="text-2xl">📋</span>
                        </div>
                        <h3 className="text-lg font-semibold text-card-foreground mb-2">
                          Нет активных задач
                        </h3>
                        <p className="text-muted-foreground">
                          У вас пока нет назначенных задач. Обратитесь к администратору для получения задач.
                        </p>
                      </div>
                    ) : (
                      tasks.map((task) => (
                        <TaskCard 
                          key={task.id} 
                          task={task} 
                          onStatusChange={handleStatusChange}
                        />
                      ))
                    )}
                  </div>
                </CardContent>
              </Card>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default Index;
