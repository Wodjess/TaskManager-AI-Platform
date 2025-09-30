import { useState, useEffect } from 'react';
import { Navigate } from 'react-router-dom';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useUserRole } from '@/hooks/useUserRole';
import { useToast } from '@/hooks/use-toast';
import UserLayout from '@/components/UserLayout';
import { TrendingUp, CheckCircle2, Clock, AlertCircle, DollarSign } from 'lucide-react';
interface Task {
  id: string;
  title: string;
  description?: string;
  status: 'pending' | 'in_progress' | 'completed';
  estimated_hours?: number;
  deadline?: string;
  completed_at?: string;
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
    loading: authLoading
  } = useAuth();
  const {
    isAdmin,
    loading: roleLoading
  } = useUserRole();
  const {
    toast
  } = useToast();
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
  const fetchUserProfile = async () => {
    if (!user) return;
    try {
      const {
        data,
        error
      } = await supabase.from('profiles').select('*').eq('user_id', user.id).single();
      if (error) throw error;
      setProfile(data);
    } catch (error) {
      console.error('Error fetching profile:', error);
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
        // Apply early completion bonus: 0.5% per hour early, max 50%
        const earlyMs = deadline.getTime() - completedAt.getTime();
        const earlyHours = earlyMs / (1000 * 60 * 60);
        const bonus = Math.min(0.005 * earlyHours, 0.5);
        hours = hours * (1 + bonus);
      }
    }
    
    return hours;
  };
  const fetchTaskStats = async () => {
    if (!user) return;
    try {
      setLoading(true);
      const {
        data,
        error
      } = await supabase.from('tasks').select('id, title, description, status, estimated_hours, deadline, completed_at').eq('assigned_to', user.id);
      if (error) throw error;
      setTasks(data as Task[]);
      const total = data.length;
      const completed = data.filter(t => t.status === 'completed').length;
      const inProgress = data.filter(t => t.status === 'in_progress').length;
      const pending = data.filter(t => t.status === 'pending').length;
      const completionRate = total > 0 ? Math.round(completed / total * 100) : 0;

      // Get hourly rate from localStorage multiplier
      const multiplier = parseFloat(localStorage.getItem('kpi-hours-multiplier') || '1');
      
      // Calculate total hours using calculateFinalHours for each task
      let totalEstimatedHours = data.reduce((sum, t) => sum + calculateFinalHours(t as Task, multiplier), 0);
      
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
  useEffect(() => {
    if (user && !isAdmin) {
      fetchUserProfile();
    }
  }, [user, isAdmin]);
  useEffect(() => {
    if (user && !isAdmin && profile) {
      fetchTaskStats();
    }
  }, [user, isAdmin, profile]);

  // Authentication redirect check
  if (!authLoading && !user) {
    return <Navigate to="/auth" replace />;
  }

  // Redirect admins to main page
  if (!roleLoading && isAdmin) {
    return <Navigate to="/" replace />;
  }
  if (authLoading || roleLoading || loading) {
    return <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
          <p className="text-muted-foreground">Загрузка...</p>
        </div>
      </div>;
  }
  return <UserLayout username={profile?.username}>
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
            <CardTitle>Оценка времени выполнения</CardTitle>
            <CardDescription>
              Ваши задачи с оценкой времени выполнения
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
                {(() => {
              const multiplier = parseFloat(localStorage.getItem('kpi-hours-multiplier') || '1');
              return tasks.filter(t => t.estimated_hours).map(task => {
                const estimatedHours = (task.estimated_hours || 0) * multiplier;
                const finalHours = calculateFinalHours(task, multiplier);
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
              });
            })()}
              </div> : <div className="text-center py-8 text-muted-foreground">
                <p>Пока нет задач с оценкой времени</p>
                <p className="text-sm mt-1">Администратор может оценить ваши задачи</p>
              </div>}
          </CardContent>
        </Card>

        <div className="grid gap-4 md:grid-cols-2">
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
                  <div className="h-full bg-primary transition-all duration-300" style={{
                  width: `${stats.completionRate}%`
                }} />
                </div>
                <p className="text-xs text-muted-foreground">
                  {stats.completed} из {stats.total} задач выполнено
                </p>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <div>
                <CardTitle>Расчёт зарплаты</CardTitle>
                <CardDescription className="mt-1.5">
                  На основе отработанных часов
                </CardDescription>
              </div>
              <DollarSign className="h-5 w-5 text-green-500" />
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