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
    if (user && !isAdmin) {
      fetchUserTasks();
      fetchUserProfile();
    }
  }, [user, isAdmin]);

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
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
          <p className="text-muted-foreground">Загрузка...</p>
        </div>
      </div>
    );
  }

  if (isAdmin) {
    return (
      <div className="min-h-screen bg-background">
        <header className="border-b bg-card">
          <div className="container mx-auto px-4 py-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <User className="w-6 h-6" />
                <span className="font-semibold">Task Manager</span>
              </div>
              <Button variant="outline" onClick={signOut}>
                <LogOut className="w-4 h-4 mr-2" />
                Выйти
              </Button>
            </div>
          </div>
        </header>
        <main className="container mx-auto px-4 py-8">
          <AdminPanel />
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b bg-card">
        <div className="container mx-auto px-4 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <User className="w-6 h-6" />
              <div>
                <span className="font-semibold">Task Manager</span>
                {profile && (
                  <p className="text-sm text-muted-foreground">
                    Добро пожаловать, {profile.username}!
                  </p>
                )}
              </div>
            </div>
            <Button variant="outline" onClick={signOut}>
              <LogOut className="w-4 h-4 mr-2" />
              Выйти
            </Button>
          </div>
        </div>
      </header>
      
      <main className="container mx-auto px-4 py-8">
        <div className="space-y-6">
          <div>
            <h1 className="text-3xl font-bold">Мои задачи</h1>
            <p className="text-muted-foreground">
              Управляйте своими назначенными задачами
            </p>
          </div>

          {tasks.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center py-12">
                <div className="text-center">
                  <h3 className="text-lg font-semibold mb-2">Задач пока нет</h3>
                  <p className="text-muted-foreground">
                    Задачи появятся здесь, когда администратор назначит их вам
                  </p>
                </div>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-4">
              {tasks.map((task) => (
                <TaskCard 
                  key={task.id} 
                  task={task} 
                  onStatusChange={handleStatusChange}
                />
              ))}
            </div>
          )}
        </div>
      </main>
    </div>
  );
};

export default Index;
