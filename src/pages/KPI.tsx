import { useState, useEffect } from 'react';
import { Navigate } from 'react-router-dom';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useUserRole } from '@/hooks/useUserRole';
import { useToast } from '@/hooks/use-toast';
import UserLayout from '@/components/UserLayout';
import { TrendingUp, CheckCircle2, Clock, AlertCircle } from 'lucide-react';

interface Task {
  id: string;
  title: string;
  description?: string;
  status: 'pending' | 'in_progress' | 'completed';
  estimated_hours?: number;
}

interface TaskStats {
  total: number;
  completed: number;
  inProgress: number;
  pending: number;
  completionRate: number;
  totalEstimatedHours: number;
}

const KPI = () => {
  const { user, loading: authLoading } = useAuth();
  const { isAdmin, loading: roleLoading } = useUserRole();
  const { toast } = useToast();
  const [profile, setProfile] = useState<any>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [stats, setStats] = useState<TaskStats>({
    total: 0,
    completed: 0,
    inProgress: 0,
    pending: 0,
    completionRate: 0,
    totalEstimatedHours: 0,
  });
  const [loading, setLoading] = useState(true);
  const [estimating, setEstimating] = useState(false);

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

  const fetchTaskStats = async () => {
    if (!user) return;
    
    try {
      setLoading(true);
      const { data, error } = await supabase
        .from('tasks')
        .select('id, title, description, status, estimated_hours')
        .eq('assigned_to', user.id);

      if (error) throw error;

      setTasks(data as Task[]);

      const total = data.length;
      const completed = data.filter(t => t.status === 'completed').length;
      const inProgress = data.filter(t => t.status === 'in_progress').length;
      const pending = data.filter(t => t.status === 'pending').length;
      const completionRate = total > 0 ? Math.round((completed / total) * 100) : 0;
      const totalEstimatedHours = data.reduce((sum, t) => sum + (t.estimated_hours || 0), 0);

      setStats({
        total,
        completed,
        inProgress,
        pending,
        completionRate,
        totalEstimatedHours,
      });
    } catch (error) {
      console.error('Error fetching task stats:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось загрузить статистику",
      });
    } finally {
      setLoading(false);
    }
  };

  const estimateAllTasks = async () => {
    if (!user) return;
    
    setEstimating(true);
    const tasksToEstimate = tasks.filter(t => !t.estimated_hours);
    
    if (tasksToEstimate.length === 0) {
      toast({
        title: "Все задачи уже оценены",
        description: "У всех задач уже есть AI-оценка времени выполнения",
      });
      setEstimating(false);
      return;
    }

    toast({
      title: "Начинаем оценку",
      description: `Оцениваем ${tasksToEstimate.length} задач...`,
    });

    let successCount = 0;
    let errorCount = 0;

    for (const task of tasksToEstimate) {
      try {
        const { data, error } = await supabase.functions.invoke('estimate-task-hours', {
          body: {
            title: task.title,
            description: task.description,
            taskId: task.id
          }
        });

        if (error) throw error;

        // Update task in database
        await supabase
          .from('tasks')
          .update({ estimated_hours: data.hours })
          .eq('id', task.id);

        successCount++;
      } catch (error) {
        console.error(`Error estimating task ${task.id}:`, error);
        errorCount++;
      }
    }

    setEstimating(false);

    if (successCount > 0) {
      toast({
        title: "Оценка завершена",
        description: `Успешно оценено задач: ${successCount}${errorCount > 0 ? `, ошибок: ${errorCount}` : ''}`,
      });
      // Refresh data
      fetchTaskStats();
    } else {
      toast({
        variant: "destructive",
        title: "Ошибка оценки",
        description: "Не удалось оценить задачи. Попробуйте позже.",
      });
    }
  };

  useEffect(() => {
    if (user && !isAdmin) {
      fetchTaskStats();
      fetchUserProfile();
    }
  }, [user, isAdmin]);

  // Authentication redirect check
  if (!authLoading && !user) {
    return <Navigate to="/auth" replace />;
  }

  // Redirect admins to main page
  if (!roleLoading && isAdmin) {
    return <Navigate to="/" replace />;
  }

  if (authLoading || roleLoading || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
          <p className="text-muted-foreground">Загрузка...</p>
        </div>
      </div>
    );
  }

  return (
    <UserLayout username={profile?.username}>
      <div className="space-y-6">
        <div>
          <h1 className="font-bold text-4xl text-slate-100">KPI</h1>
          <p className="text-muted-foreground">
            Ваши ключевые показатели эффективности
          </p>
        </div>

        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">
                Всего задач
              </CardTitle>
              <TrendingUp className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{stats.total}</div>
              <p className="text-xs text-muted-foreground">
                Назначенных вам задач
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">
                Выполнено
              </CardTitle>
              <CheckCircle2 className="h-4 w-4 text-green-500" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{stats.completed}</div>
              <p className="text-xs text-muted-foreground">
                Завершенных задач
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">
                В работе
              </CardTitle>
              <Clock className="h-4 w-4 text-blue-500" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{stats.inProgress}</div>
              <p className="text-xs text-muted-foreground">
                Активных задач
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">
                Ожидают
              </CardTitle>
              <AlertCircle className="h-4 w-4 text-yellow-500" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{stats.pending}</div>
              <p className="text-xs text-muted-foreground">
                В очереди
              </p>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>AI-оценка времени выполнения</CardTitle>
            <CardDescription>
              Используйте AI для оценки времени выполнения задач
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-muted-foreground">
                  Всего часов на выполнение: <span className="font-bold text-lg text-foreground">{stats.totalEstimatedHours.toFixed(1)}</span>
                </p>
                <p className="text-xs text-muted-foreground mt-1">
                  {tasks.filter(t => t.estimated_hours).length} из {tasks.length} задач оценено
                </p>
              </div>
              <Button 
                onClick={estimateAllTasks}
                disabled={estimating || tasks.length === 0}
              >
                {estimating ? 'Оцениваем...' : 'Оценить задачи'}
              </Button>
            </div>

            {tasks.length > 0 && (
              <div className="space-y-2 mt-4">
                <h4 className="text-sm font-medium">Задачи с оценкой:</h4>
                {tasks
                  .filter(t => t.estimated_hours)
                  .map(task => (
                    <div 
                      key={task.id}
                      className="flex items-center justify-between p-3 rounded-lg bg-muted/50"
                    >
                      <div className="flex-1">
                        <p className="font-medium text-sm">{task.title}</p>
                        {task.description && (
                          <p className="text-xs text-muted-foreground mt-1">
                            {task.description.length > 50 
                              ? `${task.description.substring(0, 50)}...`
                              : task.description
                            }
                          </p>
                        )}
                      </div>
                      <div className="ml-4 text-right">
                        <p className="font-bold text-primary">{task.estimated_hours?.toFixed(1)} ч</p>
                        <p className="text-xs text-muted-foreground">оценка AI</p>
                      </div>
                    </div>
                  ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Процент выполнения</CardTitle>
            <CardDescription>
              Отношение выполненных задач к общему количеству
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">Выполнено задач</span>
                <span className="text-2xl font-bold">{stats.completionRate}%</span>
              </div>
              <div className="w-full bg-secondary rounded-full h-4 overflow-hidden">
                <div 
                  className="h-full bg-primary transition-all duration-300"
                  style={{ width: `${stats.completionRate}%` }}
                />
              </div>
              <p className="text-xs text-muted-foreground">
                {stats.completed} из {stats.total} задач выполнено
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    </UserLayout>
  );
};

export default KPI;
