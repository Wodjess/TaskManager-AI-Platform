import { useState, useEffect } from 'react';
import { Navigate } from 'react-router-dom';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useUserRole } from '@/hooks/useUserRole';
import { useToast } from '@/hooks/use-toast';
import { useWorkspace } from '@/hooks/useWorkspace';
import UserLayout from '@/components/UserLayout';
import { TrendingUp, CheckCircle2, Clock, AlertCircle, RussianRuble, Shield } from 'lucide-react';
interface Task {
  id: string;
  title: string;
  description?: string;
  status: 'pending' | 'in_progress' | 'completed';
  estimated_hours?: number;
  deadline?: string;
  completed_at?: string;
  updated_at?: string;
}
interface TaskStats {
  total: number;
  completed: number;
  inProgress: number;
  pending: number;
  completionRate: number;
  totalEstimatedHours: number;
  estimatedSalary: number;
  hourlyRate: number;
}
const KPI = () => {
  const {
    user,
    loading: authLoading,
    isSessionStable
  } = useAuth();
  const {
    isAdmin,
    loading: roleLoading
  } = useUserRole(user);
  const {
    toast
  } = useToast();
  const { currentWorkspaceId, loading: workspaceLoading } = useWorkspace();
  const [profile, setProfile] = useState<any>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [stats, setStats] = useState<TaskStats>({
    total: 0,
    completed: 0,
    inProgress: 0,
    pending: 0,
    completionRate: 0,
    totalEstimatedHours: 0,
    estimatedSalary: 0,
    hourlyRate: 0
  });
  const [loading, setLoading] = useState(true);
  const [hoursMultiplier, setHoursMultiplier] = useState<number>(1);
  const [retryCount, setRetryCount] = useState(0);
  const fetchUserProfile = async () => {
    if (!user) return;
    try {
      const {
        data,
        error
      } = await supabase.from('profiles').select('*').eq('user_id', user.id).maybeSingle();
      if (error && error.code !== 'PGRST116') throw error;
      setProfile(data);
    } catch (error) {
      console.error('Error fetching profile:', error);
      setProfile(null);
    }
  };

  const fetchSettings = async () => {
    if (!currentWorkspaceId) return;
    try {
      // Use RPC to get multiplier without exposing the value to users
      const { data, error } = await supabase.rpc('get_hours_multiplier', { 
        _workspace_id: currentWorkspaceId 
      });

      if (error) throw error;

      if (data) {
        setHoursMultiplier(data);
      }
    } catch (error) {
      console.error('Error fetching settings:', error);
    }
  };
  // Calculate final hours with overdue penalty and early completion bonus
  const calculateFinalHours = (task: Task, hoursMultiplier: number): number => {
    if (!task.estimated_hours) return 0;
    
    let hours = task.estimated_hours * hoursMultiplier;
    
    // Apply bonus/penalty if task has deadline and completion time
    if (task.deadline && task.completed_at && task.status === 'completed') {
      const deadline = new Date(task.deadline);
      const completedAt = new Date(task.completed_at);
      
      if (completedAt > deadline) {
        // Apply overdue penalty: 5% per overdue hour
        const overdueMs = completedAt.getTime() - deadline.getTime();
        const overdueHours = overdueMs / (1000 * 60 * 60);
        const penalty = 0.05 * overdueHours;
        hours = hours * (1 - penalty);
      } else if (completedAt < deadline) {
        // Apply early completion bonus: 0.5% per hour early, max 25%
        const earlyMs = deadline.getTime() - completedAt.getTime();
        const earlyHours = earlyMs / (1000 * 60 * 60);
        const bonus = Math.min(0.005 * earlyHours, 0.25);
        hours = hours * (1 + bonus);
      }
    }
    
    return hours;
  };
  const fetchTaskStats = async () => {
    if (!user) return;
    try {
      setLoading(true);
      
      // Get current month start and end dates
      const now = new Date();
      const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
      const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59);
      
      const {
        data,
        error
      } = await supabase.from('tasks').select('id, title, description, status, estimated_hours, deadline, completed_at, updated_at').eq('assigned_to', user.id);
      if (error) throw error;
      
      // Filter completed tasks that were completed in current month
      const completedTasksThisMonth = (data as Task[]).filter(t => {
        if (t.status !== 'completed') return false;
        
        // Filter ONLY by completion date
        const completedDate = t.completed_at ? new Date(t.completed_at) : new Date(t.updated_at);
        return completedDate >= monthStart && completedDate <= monthEnd;
      });
      
      setTasks(completedTasksThisMonth);
      const total = completedTasksThisMonth.length;
      const completed = completedTasksThisMonth.length;
      const inProgress = 0;
      const pending = 0;
      const completionRate = 100;

      // Calculate total hours using calculateFinalHours for each task with multiplier from database
      let totalEstimatedHours = completedTasksThisMonth.reduce((sum, t) => sum + calculateFinalHours(t as Task, hoursMultiplier), 0);
      
      // Apply penalty and bonus percentages from profile
      const penaltyPercent = profile?.penalty_percentage || 0;
      const bonusPercent = profile?.bonus_percentage || 0;
      
      // Store hours before penalties/bonuses for display
      const hoursBeforeAdjustments = totalEstimatedHours;
      
      // Apply penalty first, then bonus
      totalEstimatedHours = totalEstimatedHours * (1 - penaltyPercent / 100);
      totalEstimatedHours = totalEstimatedHours * (1 + bonusPercent / 100);

      // Calculate salary based on profile salary and hours
      const salary = profile?.salary || 0;
      const hourlyRate = salary / 160;
      const estimatedSalary = totalEstimatedHours * hourlyRate;
      setStats({
        total,
        completed,
        inProgress,
        pending,
        completionRate,
        totalEstimatedHours,
        estimatedSalary,
        hourlyRate
      });
    } catch (error) {
      console.error('Error fetching task stats:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось загрузить статистику"
      });
    } finally {
      setLoading(false);
    }
  };
  // Wait for session to be stable before making any requests
  useEffect(() => {
    if (user && !isAdmin && isSessionStable) {
      fetchUserProfile();
    }
  }, [user, isAdmin, isSessionStable]);
  
  useEffect(() => {
    if (user && !isAdmin && currentWorkspaceId && isSessionStable) {
      fetchSettings();
    }
  }, [user, isAdmin, currentWorkspaceId, isSessionStable]);
  
  useEffect(() => {
    if (user && !isAdmin && profile && isSessionStable) {
      fetchTaskStats();
    }
  }, [user, isAdmin, profile, hoursMultiplier, isSessionStable]);

  // Retry mechanism for empty data after session stabilizes
  useEffect(() => {
    if (isSessionStable && user && !isAdmin && !loading && tasks.length === 0 && retryCount < 2) {
      const timer = setTimeout(() => {
        console.log('[KPI] Retrying data fetch after empty result, attempt:', retryCount + 1);
        setRetryCount(prev => prev + 1);
        fetchUserProfile();
      }, 1000);
      return () => clearTimeout(timer);
    }
  }, [isSessionStable, user, isAdmin, loading, tasks.length, retryCount]);

  // Subscribe to task updates
  useEffect(() => {
    if (!user || isAdmin) return;

    const channel = supabase
      .channel('kpi-task-updates')
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'tasks',
          filter: `assigned_to=eq.${user.id}`
        },
        () => {
          // Refetch stats when any task is updated
          fetchTaskStats();
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [user, isAdmin, profile, hoursMultiplier]);

  // Authentication redirect check
  if (!authLoading && !user) {
    return <Navigate to="/auth" replace />;
  }

  // Redirect admins to main page
  if (!roleLoading && isAdmin) {
    return <Navigate to="/" replace />;
  }
  if (authLoading || roleLoading || loading || workspaceLoading || !isSessionStable) {
    return <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
          <p className="text-muted-foreground">
            {!isSessionStable ? 'Стабилизация сессии...' : 'Загрузка...'}
          </p>
        </div>
      </div>;
  }
  return <UserLayout username={profile?.username}>
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="font-bold text-4xl text-slate-100">KPI</h1>
            <p className="text-muted-foreground">
              Ваши ключевые показатели эффективности за {new Date().toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' })}
            </p>
          </div>
          <Button onClick={fetchTaskStats} disabled={loading} variant="outline">
            {loading ? 'Обновление...' : 'Обновить'}
          </Button>
        </div>

        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">
                Закрыто задач за месяц
              </CardTitle>
              <CheckCircle2 className="h-4 w-4 text-green-500" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{stats.completed}</div>
              <p className="text-xs text-muted-foreground">
                Выполнено в {new Date().toLocaleDateString('ru-RU', { month: 'long' })}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">
                Часов отработано
              </CardTitle>
              <Clock className="h-4 w-4 text-blue-500" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{stats.totalEstimatedHours.toFixed(1)} ч</div>
              <p className="text-xs text-muted-foreground">
                С учетом бонусов и штрафов
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">
                Балл Безопасности
              </CardTitle>
              <Shield className="h-4 w-4 text-purple-500" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{profile?.safety_score || 0}</div>
              <p className="text-xs text-muted-foreground">
                Обновляется каждый месяц
              </p>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Детализация по задачам</CardTitle>
            <CardDescription>
              Задачи закрытые в {new Date().toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' })}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <p className="text-sm text-muted-foreground">
                Всего часов на выполнение: <span className="font-bold text-lg text-foreground">{stats.totalEstimatedHours.toFixed(1)}</span>
              </p>
              <p className="text-xs text-muted-foreground mt-1">
                {tasks.filter(t => t.estimated_hours).length} из {tasks.length} задач оценено
              </p>
            </div>

            {tasks.filter(t => t.estimated_hours).length > 0 ? <div className="space-y-2 mt-4">
                <h4 className="text-sm font-medium">Задачи с оценкой:</h4>
                {tasks.filter(t => t.estimated_hours).map(task => {
                const estimatedHours = (task.estimated_hours || 0) * hoursMultiplier;
                const finalHours = calculateFinalHours(task, hoursMultiplier);
                const hasBonusPenalty = task.status === 'completed' && task.deadline && task.completed_at;
                
                return <div key={task.id} className="flex items-center justify-between p-3 rounded-lg bg-muted/50">
                          <div className="flex-1">
                            <p className="font-medium text-sm">{task.title}</p>
                            {task.description && <p className="text-xs text-muted-foreground mt-1">
                                {task.description.length > 50 ? `${task.description.substring(0, 50)}...` : task.description}
                              </p>}
                          </div>
                          <div className="ml-4 text-right">
                            {hasBonusPenalty ? (
                              <>
                                <p className="text-xs text-muted-foreground line-through">{estimatedHours.toFixed(1)} ч</p>
                                <p className="font-bold text-primary">{finalHours.toFixed(1)} ч</p>
                              </>
                            ) : (
                              <p className="font-bold text-primary">{estimatedHours.toFixed(1)} ч</p>
                            )}
                          </div>
                         </div>;
              })}
              </div> : <div className="text-center py-8 text-muted-foreground">
                <p>Пока нет задач с оценкой времени</p>
                <p className="text-sm mt-1">Администратор может оценить ваши задачи</p>
              </div>}
          </CardContent>
        </Card>

        <div className="grid gap-4 md:grid-cols-1">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <div>
                <CardTitle>Расчёт зарплаты</CardTitle>
                <CardDescription className="mt-1.5">
                  За {new Date().toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' })}
                </CardDescription>
              </div>
              <RussianRuble className="h-5 w-5 text-green-500" />
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Выполнено задач</p>
                <p className="text-lg font-bold">{stats.completed}</p>
              </div>
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Всего часов</p>
                <p className="text-lg font-semibold">{stats.totalEstimatedHours.toFixed(1)} ч</p>
              </div>
              
              {/* Show penalty and bonus if they exist */}
              {(profile?.penalty_percentage > 0 || profile?.bonus_percentage > 0) && (
                <div className="pt-2 space-y-2 border-t">
                  {profile?.penalty_percentage > 0 && (
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-red-500">Штраф ({profile.penalty_percentage}%):</span>
                      <span className="font-medium text-red-500">
                        -{(stats.totalEstimatedHours / ((1 - profile.penalty_percentage / 100) * (1 + (profile.bonus_percentage || 0) / 100)) * profile.penalty_percentage / 100).toFixed(1)} ч
                      </span>
                    </div>
                  )}
                  {profile?.bonus_percentage > 0 && (
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-green-600">Награда (+{profile.bonus_percentage}%):</span>
                      <span className="font-medium text-green-600">
                        +{(stats.totalEstimatedHours / ((1 - (profile.penalty_percentage || 0) / 100) * (1 + profile.bonus_percentage / 100)) * (1 - (profile.penalty_percentage || 0) / 100) * profile.bonus_percentage / 100).toFixed(1)} ч
                      </span>
                    </div>
                  )}
                </div>
              )}
              
              <div className="pt-3 border-t">
                <p className="text-xs text-muted-foreground mb-1">Ожидаемая зарплата</p>
                <p className="text-2xl font-bold text-green-600">
                  {stats.estimatedSalary.toLocaleString('ru-RU', {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2
                })} ₽
                </p>
              </div>
              {profile?.salary === 0 && <p className="text-xs text-yellow-600 mt-2">
                  ⚠️ Администратор еще не установил вашу зарплату
                </p>}
            </CardContent>
          </Card>
        </div>
      </div>
    </UserLayout>;
};
export default KPI;