import { useState, useEffect, useRef } from 'react';
import { Navigate } from 'react-router-dom';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useUserRole } from '@/hooks/useUserRole';
import { useToast } from '@/hooks/use-toast';
import { useWorkspace } from '@/hooks/useWorkspace';
import { TrendingUp, CheckCircle2, Clock, AlertCircle, Sparkles, Edit2, Save, X, Settings, Coins, User, BookOpen, Send, Loader2, Trash2 } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

interface Task {
  id: string;
  title: string;
  description?: string;
  status: 'pending' | 'in_progress' | 'completed';
  estimated_hours?: number;
  assigned_to?: string;
  deadline?: string;
  completed_at?: string;
  updated_at?: string;
  profiles?: {
    username?: string;
  };
}

interface UserProfile {
  user_id: string;
  username: string;
  salary: number;
  penalty_percentage?: number;
  bonus_percentage?: number;
  safety_score?: number;
  safety_score_last_updated?: string;
}

interface EmployeeKPI {
  user_id: string;
  username: string;
  salary: number;
  completedTasksCount: number;
  totalHours: number;
  expectedSalary: number;
  penalty_percentage?: number;
  bonus_percentage?: number;
}

interface TaskStats {
  total: number;
  completed: number;
  inProgress: number;
  pending: number;
  completionRate: number;
  totalEstimatedHours: number;
  estimatedTasks: number;
}

interface AdminKPIProps {
  embedded?: boolean;
}

const AdminKPI = ({ embedded = false }: AdminKPIProps) => {
  const { user, loading: authLoading } = useAuth();
  const { isAdmin, loading: roleLoading } = useUserRole(user);
  const { toast } = useToast();
  const { currentWorkspaceId, loading: workspaceLoading } = useWorkspace();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [stats, setStats] = useState<TaskStats>({
    total: 0,
    completed: 0,
    inProgress: 0,
    pending: 0,
    completionRate: 0,
    totalEstimatedHours: 0,
    estimatedTasks: 0,
  });
  const [loading, setLoading] = useState(true);
  const [estimatingTaskId, setEstimatingTaskId] = useState<string | null>(null);
  const [estimatingAll, setEstimatingAll] = useState(false);
  const [estimationProgress, setEstimationProgress] = useState({ current: 0, total: 0 });
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState<string>('');
  const [hoursMultiplier, setHoursMultiplier] = useState<number>(1);
  const [tempMultiplier, setTempMultiplier] = useState<string>('1');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [editingSalaryUserId, setEditingSalaryUserId] = useState<string | null>(null);
  const [salaryValue, setSalaryValue] = useState<string>('');
  const [employeeKPIs, setEmployeeKPIs] = useState<EmployeeKPI[]>([]);
  const [activeTab, setActiveTab] = useState<string>('tasks');
  const [selectedEmployee, setSelectedEmployee] = useState<EmployeeKPI | null>(null);
  const [employeeTasks, setEmployeeTasks] = useState<Task[]>([]);
  const [employeeDetailsOpen, setEmployeeDetailsOpen] = useState(false);
  const [editingPenalty, setEditingPenalty] = useState(false);
  const [editingBonus, setEditingBonus] = useState(false);
  const [penaltyValue, setPenaltyValue] = useState<string>('');
  const [bonusValue, setBonusValue] = useState<string>('');
  const [editingSafetyScoreUserId, setEditingSafetyScoreUserId] = useState<string | null>(null);
  const [safetyScoreValue, setSafetyScoreValue] = useState<string>('');
  
  // Knowledge base chat state
  const [chatMessages, setChatMessages] = useState<{ role: 'user' | 'assistant'; content: string }[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);

  // Prevent repeated initial loads (incl. React StrictMode remounts within the same tab)
  const lastInitializedWorkspaceRef = useRef<string | null>(null);


  const fetchUsers = async () => {
    if (!currentWorkspaceId) return;

    try {
      // First get workspace members
      const { data: members, error: membersError } = await supabase
        .from('workspace_members')
        .select('user_id')
        .eq('workspace_id', currentWorkspaceId);

      if (membersError) throw membersError;

      const userIds = members?.map(m => m.user_id) || [];
      
      if (userIds.length === 0) {
        setUsers([]);
        return;
      }

      const { data, error } = await supabase
        .from('profiles')
        .select('user_id, username, salary, penalty_percentage, bonus_percentage, safety_score, safety_score_last_updated')
        .in('user_id', userIds)
        .order('username');

      if (error) throw error;
      setUsers(data as UserProfile[]);
    } catch (error) {
      console.error('Error fetching users:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось загрузить пользователей",
      });
    }
  };

  const startEditingSafetyScore = (user: UserProfile) => {
    setEditingSafetyScoreUserId(user.user_id);
    setSafetyScoreValue((user.safety_score || 0).toString());
  };

  const cancelEditingSafetyScore = () => {
    setEditingSafetyScoreUserId(null);
    setSafetyScoreValue('');
  };

  const saveSafetyScore = async (userId: string) => {
    const safetyScore = parseFloat(safetyScoreValue);
    
    if (isNaN(safetyScore) || safetyScore < 0) {
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Введите корректное значение балла безопасности",
      });
      return;
    }

    try {
      const { error } = await supabase
        .from('profiles')
        .update({ 
          safety_score: safetyScore,
          safety_score_last_updated: new Date().toISOString()
        })
        .eq('user_id', userId);

      if (error) throw error;

      toast({
        title: "Балл безопасности обновлен",
        description: `Установлено ${safetyScore} баллов`,
      });

      setEditingSafetyScoreUserId(null);
      setSafetyScoreValue('');
      fetchUsers();
    } catch (error) {
      console.error('Error updating safety score:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось обновить балл безопасности",
      });
    }
  };

  // Calculate final hours with overdue penalty and early completion bonus
  const calculateFinalHours = (task: Task, multiplier: number): number => {
    if (!task.estimated_hours) return 0;
    
    let hours = task.estimated_hours * multiplier;
    
    // Apply bonus/penalty if task has deadline and completion time
    if (task.deadline && task.completed_at) {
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

  const fetchEmployeeKPIs = async () => {
    if (!currentWorkspaceId) return;

    try {
      // First get workspace members
      const { data: members, error: membersError } = await supabase
        .from('workspace_members')
        .select('user_id')
        .eq('workspace_id', currentWorkspaceId);

      if (membersError) throw membersError;

      const userIds = members?.map(m => m.user_id) || [];
      
      if (userIds.length === 0) {
        setEmployeeKPIs([]);
        return;
      }

      // Fetch all completed tasks for this workspace
      const { data: tasksData, error: tasksError } = await supabase
        .from('tasks')
        .select('assigned_to, estimated_hours, completed_at, updated_at, deadline')
        .eq('status', 'completed')
        .eq('workspace_id', currentWorkspaceId)
        .not('assigned_to', 'is', null);

      if (tasksError) throw tasksError;

      console.log('Completed tasks:', tasksData);

      // Fetch users with their salaries (only workspace members)
      const { data: usersData, error: usersError } = await supabase
        .from('profiles')
        .select('user_id, username, salary, penalty_percentage, bonus_percentage')
        .in('user_id', userIds);

      if (usersError) throw usersError;

      // Get current month start and end dates for filtering
      const now = new Date();
      const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
      const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59);

      // Calculate KPIs for each employee
      const kpis: EmployeeKPI[] = (usersData || []).map(user => {
        const userTasks = (tasksData || []).filter(t => {
          if (t.assigned_to !== user.user_id) return false;
          
          // Filter ONLY by completion date in current month
          const completedDate = t.completed_at ? new Date(t.completed_at) : new Date(t.updated_at);
          return completedDate >= monthStart && completedDate <= monthEnd;
        });

        const completedTasksCount = userTasks.length;
        let totalHours = userTasks.reduce((sum, t) => sum + calculateFinalHours(t as Task, hoursMultiplier), 0);
        
        // Apply penalty and bonus percentages from profile
        const penaltyPercent = user.penalty_percentage || 0;
        const bonusPercent = user.bonus_percentage || 0;
        
        // Apply penalty first, then bonus
        totalHours = totalHours * (1 - penaltyPercent / 100);
        totalHours = totalHours * (1 + bonusPercent / 100);
        
        const hourlyRate = (user.salary || 0) / 160;
        const expectedSalary = totalHours * hourlyRate;

        console.log(`User ${user.username}: ${completedTasksCount} tasks, ${totalHours.toFixed(1)} hours, ${expectedSalary.toFixed(2)} RUB`);

        return {
          user_id: user.user_id,
          username: user.username || 'Без имени',
          salary: user.salary || 0,
          completedTasksCount,
          totalHours,
          expectedSalary,
          penalty_percentage: user.penalty_percentage,
          bonus_percentage: user.bonus_percentage,
        };
      });

      // Sort by expected salary descending
      kpis.sort((a, b) => b.expectedSalary - a.expectedSalary);
      
      setEmployeeKPIs(kpis);
    } catch (error) {
      console.error('Error fetching employee KPIs:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось загрузить KPI сотрудников",
      });
    }
  };

  const fetchEmployeeTasks = async (userId: string) => {
    if (!currentWorkspaceId) return;

    try {
      // Get current month start and end dates for filtering
      const now = new Date();
      const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
      const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59);

      const { data: tasksData, error } = await supabase
        .from('tasks')
        .select(`
          id,
          title,
          description,
          status,
          estimated_hours,
          assigned_to,
          completed_at,
          updated_at,
          deadline
        `)
        .eq('assigned_to', userId)
        .eq('workspace_id', currentWorkspaceId)
        .eq('status', 'completed')
        .order('completed_at', { ascending: false });

      if (error) throw error;

      // Filter ONLY by completion date in current month
      const filteredTasks = (tasksData || []).filter(t => {
        const completedDate = t.completed_at ? new Date(t.completed_at) : new Date(t.updated_at);
        return completedDate >= monthStart && completedDate <= monthEnd;
      });

      setEmployeeTasks(filteredTasks as Task[]);
    } catch (error) {
      console.error('Error fetching employee tasks:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось загрузить задачи сотрудника",
      });
    }
  };

  const handleEmployeeClick = async (employee: EmployeeKPI) => {
    setSelectedEmployee(employee);
    setEmployeeDetailsOpen(true);
    setPenaltyValue((employee.penalty_percentage || 0).toString());
    setBonusValue((employee.bonus_percentage || 0).toString());
    setEditingPenalty(false);
    setEditingBonus(false);
    await fetchEmployeeTasks(employee.user_id);
  };

  const updateEmployeePercentage = async (type: 'penalty' | 'bonus', value: number) => {
    if (!selectedEmployee) return;
    
    try {
      const updateData = type === 'penalty' 
        ? { penalty_percentage: value }
        : { bonus_percentage: value };
      
      const { error } = await supabase
        .from('profiles')
        .update(updateData)
        .eq('user_id', selectedEmployee.user_id);

      if (error) throw error;

      toast({
        title: "Успешно обновлено",
        description: `${type === 'penalty' ? 'Штраф' : 'Награда'} установлен${type === 'penalty' ? '' : 'а'}: ${value}%`,
      });

      // Refresh data
      await fetchEmployeeKPIs();
      
      // Update selected employee
      const updatedEmployee = {
        ...selectedEmployee,
        ...(type === 'penalty' ? { penalty_percentage: value } : { bonus_percentage: value })
      };
      setSelectedEmployee(updatedEmployee);
      
      if (type === 'penalty') {
        setEditingPenalty(false);
      } else {
        setEditingBonus(false);
      }
    } catch (error) {
      console.error('Error updating percentage:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: `Не удалось обновить ${type === 'penalty' ? 'штраф' : 'награду'}`,
      });
    }
  };

  const fetchTaskStats = async (options?: { silent?: boolean }) => {
    if (!currentWorkspaceId) return;

    const silent = options?.silent ?? false;

    try {
      if (!silent) setLoading(true);

      const { data: tasksData, error: tasksError } = await supabase
        .from('tasks')
        .select(`
          id,
          title,
          description,
          status,
          estimated_hours,
          assigned_to,
          created_at
        `)
        .eq('workspace_id', currentWorkspaceId)
        .order('created_at', { ascending: false });

      if (tasksError) throw tasksError;

      const assignedUserIds = Array.from(
        new Set((tasksData || []).map(t => t.assigned_to).filter(Boolean) as string[])
      );

      const profilesMap: Record<string, { username?: string }> = {};
      if (assignedUserIds.length > 0) {
        const { data: profiles, error: profilesError } = await supabase
          .from('profiles')
          .select('user_id, username')
          .in('user_id', assignedUserIds);
        if (profilesError) throw profilesError;
        profiles?.forEach(p => { profilesMap[p.user_id] = { username: p.username || 'Unknown' }; });
      }

      const tasksWithProfiles = (tasksData || []).map(t => ({
        ...t,
        profiles: t.assigned_to ? profilesMap[t.assigned_to] : undefined,
      }));

      setTasks(tasksWithProfiles as Task[]);

      const total = tasksWithProfiles.length;
      const completed = tasksWithProfiles.filter(t => t.status === 'completed').length;
      const inProgress = tasksWithProfiles.filter(t => t.status === 'in_progress').length;
      const pending = tasksWithProfiles.filter(t => t.status === 'pending').length;
      const completionRate = total > 0 ? Math.round((completed / total) * 100) : 0;
      const totalEstimatedHours = tasksWithProfiles.reduce((sum, t) => sum + (t.estimated_hours || 0), 0);
      const estimatedTasks = tasksWithProfiles.filter(t => t.estimated_hours).length;

      setStats({
        total,
        completed,
        inProgress,
        pending,
        completionRate,
        totalEstimatedHours,
        estimatedTasks,
      });
    } catch (error) {
      console.error('Error fetching task stats:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось загрузить статистику",
      });
    } finally {
      if (!silent) setLoading(false);
    }
  };

  const estimateTask = async (task: Task) => {
    setEstimatingTaskId(task.id);
    
    try {
      toast({
        title: "Начинаем оценку",
        description: `Оцениваем задачу "${task.title}"...`,
      });

      const { data, error } = await supabase.functions.invoke('estimate-task-hours', {
        body: {
          title: task.title,
          description: task.description,
          taskId: task.id
        }
      });

      if (error) throw error;

      // Update task in database
      const { error: updateError } = await supabase
        .from('tasks')
        .update({ estimated_hours: data.hours })
        .eq('id', task.id);

      if (updateError) throw updateError;

      toast({
        title: "Оценка завершена",
        description: `Задача оценена: ${data.hours.toFixed(1)} часов`,
      });

      // Refresh data
      fetchTaskStats();
    } catch (error) {
      console.error(`Error estimating task ${task.id}:`, error);
      toast({
        variant: "destructive",
        title: "Ошибка оценки",
        description: "Не удалось оценить задачу. Попробуйте позже.",
      });
    } finally {
      setEstimatingTaskId(null);
    }
  };

  const estimateAllTasks = async () => {
    // Get current month start and end dates
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59);
    
    // Filter tasks: no estimated hours AND completed in current month
    const tasksToEstimate = tasks.filter(t => {
      if (t.estimated_hours) return false; // Skip tasks that already have hours
      if (t.status !== 'completed') return false; // Only completed tasks
      
      // Check if completed in current month
      const completedDate = t.completed_at ? new Date(t.completed_at) : new Date(t.updated_at || '');
      return completedDate >= monthStart && completedDate <= monthEnd;
    });
    
    if (tasksToEstimate.length === 0) {
      toast({
        title: "Все задачи оценены",
        description: "У всех задач уже есть оценка времени выполнения",
      });
      return;
    }

    setEstimatingAll(true);
    setEstimationProgress({ current: 0, total: tasksToEstimate.length });

    toast({
      title: "Начинаем массовую оценку",
      description: `Оцениваем ${tasksToEstimate.length} задач...`,
    });

    let successCount = 0;
    let errorCount = 0;

    for (let i = 0; i < tasksToEstimate.length; i++) {
      const task = tasksToEstimate[i];
      setEstimationProgress({ current: i + 1, total: tasksToEstimate.length });
      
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

    setEstimatingAll(false);
    setEstimationProgress({ current: 0, total: 0 });

    if (successCount > 0) {
      toast({
        title: "Оценка завершена",
        description: `Успешно оценено: ${successCount} задач${errorCount > 0 ? `, ошибок: ${errorCount}` : ''}`,
      });
      fetchTaskStats();
    } else {
      toast({
        variant: "destructive",
        title: "Ошибка оценки",
        description: "Не удалось оценить задачи. Попробуйте позже.",
      });
    }
  };

  const startEditing = (task: Task) => {
    setEditingTaskId(task.id);
    setEditValue(task.estimated_hours?.toString() || '');
  };

  const cancelEditing = () => {
    setEditingTaskId(null);
    setEditValue('');
  };

  const saveEstimation = async (taskId: string) => {
    const hours = parseFloat(editValue);
    
    if (isNaN(hours) || hours < 0) {
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Введите корректное число часов",
      });
      return;
    }

    try {
      const { error } = await supabase
        .from('tasks')
        .update({ estimated_hours: hours })
        .eq('id', taskId);

      if (error) throw error;

      toast({
        title: "Оценка обновлена",
        description: `Установлено ${hours.toFixed(1)} часов`,
      });

      setEditingTaskId(null);
      setEditValue('');
      fetchTaskStats();
    } catch (error) {
      console.error('Error updating estimation:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось обновить оценку",
      });
    }
  };

  const startEditingSalary = (user: UserProfile) => {
    setEditingSalaryUserId(user.user_id);
    setSalaryValue(user.salary?.toString() || '0');
  };

  const cancelEditingSalary = () => {
    setEditingSalaryUserId(null);
    setSalaryValue('');
  };

  const saveSalary = async (userId: string) => {
    const salary = parseFloat(salaryValue);
    
    if (isNaN(salary) || salary < 0) {
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Введите корректное значение зарплаты",
      });
      return;
    }

    try {
      const { error } = await supabase
        .from('profiles')
        .update({ salary })
        .eq('user_id', userId);

      if (error) throw error;

      toast({
        title: "Зарплата обновлена",
        description: `Установлено ${salary.toLocaleString('ru-RU')} руб/мес`,
      });

      setEditingSalaryUserId(null);
      setSalaryValue('');
      fetchUsers();
    } catch (error) {
      console.error('Error updating salary:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось обновить зарплату",
      });
    }
  };

  const fetchSettings = async () => {
    if (!currentWorkspaceId) return;
    try {
      const { data, error } = await supabase
        .from('kpi_settings')
        .select('hours_multiplier')
        .eq('workspace_id', currentWorkspaceId)
        .maybeSingle();

      if (error) throw error;

      if (data) {
        const value = data.hours_multiplier;
        setHoursMultiplier(value);
        setTempMultiplier(value.toString());
      }
    } catch (error) {
      console.error('Error fetching settings:', error);
    }
  };

  const saveSettings = async () => {
    const value = parseFloat(tempMultiplier);
    if (isNaN(value) || value <= 0) {
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Введите корректное положительное число",
      });
      return;
    }
    
    try {
      // Get existing settings for this workspace
      const { data: existingSettings } = await supabase
        .from('kpi_settings')
        .select('id')
        .eq('workspace_id', currentWorkspaceId)
        .maybeSingle();

      if (existingSettings) {
        // Update existing
        const { error } = await supabase
          .from('kpi_settings')
          .update({ hours_multiplier: value })
          .eq('id', existingSettings.id);

        if (error) throw error;
      } else {
        // Insert new with workspace_id
        const { error } = await supabase
          .from('kpi_settings')
          .insert({ hours_multiplier: value, workspace_id: currentWorkspaceId });

        if (error) throw error;
      }

      setHoursMultiplier(value);
      setSettingsOpen(false);
      
      toast({
        title: "Настройки сохранены",
        description: `Множитель часов: ${value}`,
      });
    } catch (error) {
      console.error('Error saving settings:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось сохранить настройки",
      });
    }
  };

  const getStatusBadge = (status: string) => {
    const variants: Record<string, { variant: "default" | "secondary" | "destructive" | "outline", label: string }> = {
      pending: { variant: "outline", label: "Ожидает" },
      in_progress: { variant: "default", label: "В работе" },
      completed: { variant: "secondary", label: "Выполнено" }
    };
    
    const { variant, label } = variants[status] || variants.pending;
    return <Badge variant={variant}>{label}</Badge>;
  };

  // Объединяем все начальные загрузки в один эффект с защитой от повторных запусков
  useEffect(() => {
    let cancelled = false;

    // Ждём завершения всех загрузок состояний авторизации
    if (authLoading || roleLoading || workspaceLoading) {
      return;
    }

    // Проверяем права доступа после завершения загрузок
    if (!user || !isAdmin || !currentWorkspaceId) {
      setLoading(false);
      return;
    }

    // Не запускаем загрузку повторно для того же workspace
    if (lastInitializedWorkspaceRef.current === currentWorkspaceId) {
      return;
    }

    lastInitializedWorkspaceRef.current = currentWorkspaceId;

    const loadInitialData = async () => {
      setLoading(true);
      try {
        // Последовательная загрузка чтобы избежать rate limit
        await fetchSettings();
        await fetchTaskStats({ silent: true });
        await fetchUsers();
        await fetchEmployeeKPIs();
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    loadInitialData();

    return () => {
      cancelled = true;
    };
  }, [authLoading, roleLoading, user?.id, isAdmin, currentWorkspaceId, workspaceLoading]);

  // Отдельный эффект для обновления при смене hoursMultiplier
  useEffect(() => {
    if (user && isAdmin && !workspaceLoading && currentWorkspaceId && hoursMultiplier !== 1) {
      fetchEmployeeKPIs();
    }
  }, [hoursMultiplier]);

  useEffect(() => {
    if (activeTab === 'employee-kpi' && currentWorkspaceId && user && isAdmin) {
      fetchEmployeeKPIs();
    }
  }, [activeTab]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chatMessages]);

  const handleChatSend = async () => {
    if (!chatInput.trim() || chatLoading) return;

    const userMessage = { role: 'user' as const, content: chatInput };
    setChatMessages(prev => [...prev, userMessage]);
    setChatInput("");
    setChatLoading(true);

    try {
      const { data, error } = await supabase.functions.invoke('tasks-knowledge-chat', {
        body: {
          question: chatInput,
          chatHistory: chatMessages
        }
      });

      if (error) throw error;

      const assistantMessage = { 
        role: 'assistant' as const, 
        content: data.answer 
      };
      setChatMessages(prev => [...prev, assistantMessage]);
    } catch (error) {
      console.error('Chat error:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось отправить сообщение",
      });
      setChatMessages(prev => prev.slice(0, -1));
    } finally {
      setChatLoading(false);
    }
  };

  const handleClearChat = () => {
    setChatMessages([]);
    toast({
      title: "История очищена",
      description: "Чат начат заново",
    });
  };

  // Loading first to avoid premature redirects while role is resolving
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

  // Authentication redirect check - только для standalone режима
  if (!embedded) {
    if (!user) {
      return <Navigate to="/auth" replace />;
    }

    // Redirect non-admins to their KPI page
    if (!isAdmin) {
      return <Navigate to="/kpi" replace />;
    }
  }

  // Для embedded режима - ждём загрузку роли
  if (embedded && roleLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="font-bold text-4xl text-slate-100">KPI и оценка задач</h1>
              <p className="text-muted-foreground">
                Управление оценками времени выполнения задач
              </p>
            </div>
            <div className="flex gap-2">
              <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
                <DialogTrigger asChild>
                  <Button variant="outline">
                    <Settings className="h-4 w-4 mr-2" />
                    Настройки
                  </Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Настройки KPI</DialogTitle>
                    <DialogDescription>
                      Настройте параметры отображения задач
                    </DialogDescription>
                  </DialogHeader>
                  <div className="space-y-6 py-4">
                    <div className="space-y-2">
                      <Label htmlFor="multiplier">Множитель часов</Label>
                      <Input
                        id="multiplier"
                        type="number"
                        step="0.1"
                        min="0.1"
                        value={tempMultiplier}
                        onChange={(e) => setTempMultiplier(e.target.value)}
                        placeholder="1.0"
                      />
                      <p className="text-sm text-muted-foreground">
                        Все часы в задачах будут умножены на это значение
                      </p>
                    </div>

                    <div className="space-y-3">
                      <Label>Зарплаты сотрудников</Label>
                      <p className="text-sm text-muted-foreground">
                        Стоимость часа = ЗП / 160
                      </p>
                      <div className="space-y-2 max-h-[300px] overflow-y-auto">
                        {users.map((user) => (
                          <div key={user.user_id} className="flex items-center justify-between p-3 rounded-lg border">
                            <div className="flex-1">
                              <p className="font-medium text-sm">{user.username || 'Без имени'}</p>
                              <p className="text-xs text-muted-foreground">
                                Стоимость часа: {((user.salary || 0) / 160).toFixed(2)} руб/ч
                              </p>
                            </div>
                            {editingSalaryUserId === user.user_id ? (
                              <div className="flex items-center gap-2 ml-4">
                                <Input
                                  type="number"
                                  step="1000"
                                  min="0"
                                  value={salaryValue}
                                  onChange={(e) => setSalaryValue(e.target.value)}
                                  className="w-32 text-right"
                                  placeholder="руб/мес"
                                  autoFocus
                                />
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => saveSalary(user.user_id)}
                                >
                                  <Save className="h-4 w-4 text-green-500" />
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={cancelEditingSalary}
                                >
                                  <X className="h-4 w-4 text-red-500" />
                                </Button>
                              </div>
                            ) : (
                              <div className="flex items-center gap-2 ml-4">
                                <span className="font-bold text-sm">
                                  {(user.salary || 0).toLocaleString('ru-RU')} ₽
                                </span>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => startEditingSalary(user)}
                                >
                                  <Edit2 className="h-4 w-4" />
                                </Button>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button variant="outline" onClick={() => setSettingsOpen(false)}>
                      Отмена
                    </Button>
                    <Button onClick={saveSettings}>
                      Сохранить
                    </Button>
                  </div>
                </DialogContent>
              </Dialog>
              <Button 
                variant="default"
                onClick={estimateAllTasks}
                disabled={estimatingAll || tasks.filter(t => !t.estimated_hours).length === 0}
              >
                {estimatingAll ? (
                  <>
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2" />
                    Оцениваем {estimationProgress.current}/{estimationProgress.total}...
                  </>
                ) : (
                  <>
                  <Sparkles className="h-4 w-4 mr-2" />
                  Оценить все задачи
                </>
              )}
            </Button>
          </div>
        </div>

          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-5">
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
                  В системе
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

            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">
                  Оценено AI
                </CardTitle>
                <Sparkles className="h-4 w-4 text-purple-500" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">{stats.estimatedTasks}</div>
                <p className="text-xs text-muted-foreground">
                  {(stats.totalEstimatedHours * hoursMultiplier).toFixed(1)} часов
                </p>
              </CardContent>
            </Card>
          </div>

          <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
            <TabsList className="grid w-full grid-cols-4 max-w-[800px]">
              <TabsTrigger value="tasks">Оценка задач</TabsTrigger>
              <TabsTrigger value="employee-kpi">KPI сотрудников</TabsTrigger>
              <TabsTrigger value="safety-score">Балл Безопасности</TabsTrigger>
              <TabsTrigger value="knowledge-base">
                <BookOpen className="w-4 h-4 mr-2" />
                Методичка
              </TabsTrigger>
            </TabsList>
            
            <TabsContent value="tasks">
              <Card>
                <CardHeader>
                  <CardTitle>Оценка задач</CardTitle>
                  <CardDescription>
                    Используйте AI для автоматической оценки или установите время вручную
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Задача</TableHead>
                        <TableHead>Исполнитель</TableHead>
                        <TableHead>Статус</TableHead>
                        <TableHead className="text-right">Оценка (часы)</TableHead>
                        <TableHead className="text-right">Действия</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {tasks.map((task) => (
                        <TableRow key={task.id}>
                          <TableCell>
                            <div>
                              <p className="font-medium">{task.title}</p>
                              {task.description && (
                                <p className="text-xs text-muted-foreground mt-1">
                                  {task.description.length > 60 
                                    ? `${task.description.substring(0, 60)}...`
                                    : task.description
                                  }
                                </p>
                              )}
                            </div>
                          </TableCell>
                          <TableCell>
                            <span className="text-sm">
                              {task.profiles?.username || 'Не назначен'}
                            </span>
                          </TableCell>
                          <TableCell>
                            {getStatusBadge(task.status)}
                          </TableCell>
                          <TableCell className="text-right">
                            {editingTaskId === task.id ? (
                              <div className="flex items-center justify-end gap-2">
                                <Input
                                  type="number"
                                  step="0.5"
                                  min="0"
                                  value={editValue}
                                  onChange={(e) => setEditValue(e.target.value)}
                                  className="w-20 text-right"
                                  autoFocus
                                />
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => saveEstimation(task.id)}
                                >
                                  <Save className="h-4 w-4 text-green-500" />
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={cancelEditing}
                                >
                                  <X className="h-4 w-4 text-red-500" />
                                </Button>
                              </div>
                            ) : (
                              <div className="flex items-center justify-end gap-2">
                                {task.estimated_hours ? (
                                  <>
                                    <span className="font-bold text-primary">
                                      {(task.estimated_hours * hoursMultiplier).toFixed(1)}
                                    </span>
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      onClick={() => startEditing(task)}
                                    >
                                      <Edit2 className="h-4 w-4" />
                                    </Button>
                                  </>
                                ) : (
                                  <>
                                    <span className="text-muted-foreground text-sm mr-2">
                                      Не оценено
                                    </span>
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      onClick={() => startEditing(task)}
                                      title="Установить часы вручную"
                                    >
                                      <Edit2 className="h-4 w-4" />
                                    </Button>
                                  </>
                                )}
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => estimateTask(task)}
                              disabled={estimatingTaskId === task.id || estimatingAll}
                            >
                              {estimatingTaskId === task.id ? (
                                <>
                                  <div className="animate-spin rounded-full h-3 w-3 border-b-2 border-primary mr-2" />
                                  Оцениваем...
                                </>
                              ) : (
                                <>
                                  <Sparkles className="h-4 w-4 mr-2" />
                                  Оценить AI
                                </>
                              )}
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="employee-kpi">
              <Card>
                <CardHeader>
                  <CardTitle>KPI сотрудников</CardTitle>
                  <CardDescription>
                    Ожидаемые зарплаты сотрудников за текущий месяц
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Сотрудник</TableHead>
                        <TableHead className="text-right">Базовая ЗП</TableHead>
                        <TableHead className="text-right">Стоимость часа</TableHead>
                        <TableHead className="text-right">Выполнено задач</TableHead>
                        <TableHead className="text-right">Часов отработано</TableHead>
                        <TableHead className="text-right">Ожидаемая ЗП</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {employeeKPIs.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={6} className="text-center text-muted-foreground">
                            Нет данных о выполненных задачах за этот месяц
                          </TableCell>
                        </TableRow>
                      ) : (
                        employeeKPIs.map((kpi) => (
                          <TableRow 
                            key={kpi.user_id} 
                            className="cursor-pointer hover:bg-muted/50 transition-colors"
                            onClick={() => handleEmployeeClick(kpi)}
                          >
                            <TableCell>
                              <div className="flex items-center gap-2">
                                <User className="h-4 w-4 text-muted-foreground" />
                                <span className="font-medium">{kpi.username}</span>
                              </div>
                            </TableCell>
                            <TableCell className="text-right">
                              <span className="text-sm">
                                {kpi.salary.toLocaleString('ru-RU')} ₽
                              </span>
                            </TableCell>
                            <TableCell className="text-right">
                              <span className="text-sm text-muted-foreground">
                                {(kpi.salary / 160).toFixed(2)} ₽/ч
                              </span>
                            </TableCell>
                            <TableCell className="text-right">
                              <Badge variant="secondary">
                                {kpi.completedTasksCount}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-right">
                              <span className="font-medium">
                                {kpi.totalHours.toFixed(1)} ч
                              </span>
                            </TableCell>
                            <TableCell className="text-right">
                              <div className="flex items-center justify-end gap-2">
                                <Coins className="h-4 w-4 text-green-500" />
                                <span className="font-bold text-lg text-green-600">
                                  {kpi.expectedSalary.toLocaleString('ru-RU', { maximumFractionDigits: 0 })} ₽
                                </span>
                              </div>
                            </TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                  <div className="mt-4 p-4 bg-muted/50 rounded-lg space-y-2">
                    <p className="text-sm text-muted-foreground">
                      <strong>Примечание:</strong> Ожидаемая зарплата рассчитывается на основе выполненных задач за текущий месяц. 
                      Формула: (Часы × Множитель {hoursMultiplier} × (1 - Штраф%) × (1 + Награда%)) × (Базовая ЗП / 160 часов)
                    </p>
                    <p className="text-sm text-red-500">
                      <strong>Штраф за просрочку:</strong> Если задача закрыта после дедлайна, часы уменьшаются на 5% за каждый просроченный час
                    </p>
                    <p className="text-sm text-green-600">
                      <strong>Награда за раннее закрытие:</strong> Если задача закрыта раньше срока, часы увеличиваются на 0.5% за каждый час (макс. 50%)
                    </p>
                  </div>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="safety-score">
              <Card>
                <CardHeader>
                  <CardTitle>Балл Безопасности</CardTitle>
                  <CardDescription>
                    Балл автоматически увеличивается на 25 единиц каждый месяц. Администраторы могут менять его вручную.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Сотрудник</TableHead>
                        <TableHead className="text-right">Текущий балл</TableHead>
                        <TableHead className="text-right">Последнее обновление</TableHead>
                        <TableHead className="text-right">Действия</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {users.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={4} className="text-center text-muted-foreground">
                            Нет пользователей в системе
                          </TableCell>
                        </TableRow>
                      ) : (
                        users.map((user) => (
                          <TableRow key={user.user_id}>
                            <TableCell>
                              <div className="flex items-center gap-2">
                                <User className="h-4 w-4 text-muted-foreground" />
                                <span className="font-medium">{user.username || 'Без имени'}</span>
                              </div>
                            </TableCell>
                            <TableCell className="text-right">
                              {editingSafetyScoreUserId === user.user_id ? (
                                <div className="flex items-center justify-end gap-2">
                                  <Input
                                    type="number"
                                    step="1"
                                    min="0"
                                    value={safetyScoreValue}
                                    onChange={(e) => setSafetyScoreValue(e.target.value)}
                                    className="w-32 text-right"
                                    placeholder="Баллы"
                                    autoFocus
                                  />
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => saveSafetyScore(user.user_id)}
                                  >
                                    <Save className="h-4 w-4 text-green-500" />
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={cancelEditingSafetyScore}
                                  >
                                    <X className="h-4 w-4 text-red-500" />
                                  </Button>
                                </div>
                              ) : (
                                <div className="flex items-center justify-end gap-2">
                                  <Badge variant="secondary" className="text-lg px-3 py-1">
                                    {user.safety_score || 0}
                                  </Badge>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => startEditingSafetyScore(user)}
                                  >
                                    <Edit2 className="h-4 w-4" />
                                  </Button>
                                </div>
                              )}
                            </TableCell>
                            <TableCell className="text-right">
                              <span className="text-sm text-muted-foreground">
                                {user.safety_score_last_updated 
                                  ? new Date(user.safety_score_last_updated).toLocaleDateString('ru-RU', {
                                      day: '2-digit',
                                      month: '2-digit',
                                      year: 'numeric'
                                    })
                                  : 'Не обновлялся'
                                }
                              </span>
                            </TableCell>
                            <TableCell className="text-right">
                              {editingSafetyScoreUserId !== user.user_id && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() => startEditingSafetyScore(user)}
                                >
                                  <Edit2 className="h-4 w-4 mr-2" />
                                  Изменить
                                </Button>
                              )}
                            </TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                  <div className="mt-4 p-4 bg-muted/50 rounded-lg space-y-2">
                    <p className="text-sm text-muted-foreground">
                      <strong>Примечание:</strong> Балл безопасности автоматически увеличивается на 25 единиц каждый месяц для всех пользователей.
                    </p>
                    <p className="text-sm text-primary">
                      <strong>Администраторы</strong> могут вручную изменять балл безопасности по своему усмотрению.
                    </p>
                  </div>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="knowledge-base">
              <Card>
                <CardHeader>
                  <div className="flex items-center justify-between">
                    <div>
                      <CardTitle className="flex items-center gap-2">
                        <BookOpen className="w-5 h-5" />
                        Методичка - База знаний задач
                      </CardTitle>
                      <CardDescription>
                        Задавайте вопросы об истории задач и работе сотрудников
                      </CardDescription>
                    </div>
                    {chatMessages.length > 0 && (
                      <Button 
                        variant="ghost" 
                        size="sm" 
                        onClick={handleClearChat}
                        disabled={chatLoading}
                      >
                        <Trash2 className="h-4 w-4 mr-2" />
                        Очистить
                      </Button>
                    )}
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="space-y-4">
                    <div className="border rounded-lg p-4 min-h-[400px] max-h-[600px] overflow-y-auto bg-muted/20">
                      {chatMessages.length === 0 ? (
                        <div className="flex flex-col items-center justify-center h-full text-center py-12">
                          <BookOpen className="w-12 h-12 text-muted-foreground mb-4" />
                          <p className="text-muted-foreground mb-2">
                            Задайте вопрос о задачах или работе сотрудников
                          </p>
                          <p className="text-sm text-muted-foreground">
                            Примеры: "Кто работал над авторизацией?", "Какие задачи делал Иван в прошлом месяце?"
                          </p>
                        </div>
                      ) : (
                        <div className="space-y-4">
                          {chatMessages.map((msg, idx) => (
                            <div
                              key={idx}
                              className={`p-4 rounded-lg ${
                                msg.role === 'user'
                                  ? 'bg-primary text-primary-foreground ml-12'
                                  : 'bg-card border mr-12'
                              }`}
                            >
                              <p className="text-sm whitespace-pre-wrap leading-relaxed">{msg.content}</p>
                            </div>
                          ))}
                          {chatLoading && (
                            <div className="flex items-center gap-2 text-muted-foreground p-4">
                              <Loader2 className="h-5 w-5 animate-spin" />
                              <span className="text-sm">Анализирую базу задач...</span>
                            </div>
                          )}
                          <div ref={chatEndRef} />
                        </div>
                      )}
                    </div>

                    <div className="flex gap-2">
                      <Input
                        value={chatInput}
                        onChange={(e) => setChatInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            handleChatSend();
                          }
                        }}
                        placeholder="Например: Кто работал над системой авторизации?"
                        disabled={chatLoading}
                        className="flex-1"
                      />
                      <Button 
                        onClick={handleChatSend} 
                        disabled={!chatInput.trim() || chatLoading}
                        size="icon"
                      >
                        {chatLoading ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Send className="h-4 w-4" />
                        )}
                      </Button>
                    </div>

                    <div className="bg-muted/50 rounded-lg p-4 space-y-2">
                      <p className="text-sm font-medium">Что умеет методичка:</p>
                      <ul className="text-sm text-muted-foreground space-y-1 list-disc list-inside">
                        <li>Находит задачи по описанию или теме</li>
                        <li>Показывает историю работы каждого сотрудника</li>
                        <li>Помогает вспомнить детали прошлых решений</li>
                        <li>Отвечает на вопросы о статусе и прогрессе задач</li>
                      </ul>
                    </div>
                  </div>
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>

      {/* Employee Details Dialog */}
      <Dialog open={employeeDetailsOpen} onOpenChange={setEmployeeDetailsOpen}>
        <DialogContent className="max-w-3xl max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Детали выполненных задач</DialogTitle>
            <DialogDescription>
              {selectedEmployee && (
                <>
                  Сотрудник: <strong>{selectedEmployee.username}</strong> | 
                  Выполнено задач: <strong>{selectedEmployee.completedTasksCount}</strong> | 
                  Всего часов: <strong>{selectedEmployee.totalHours.toFixed(1)}</strong>
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          
          {/* Penalty and Bonus Section */}
          {selectedEmployee && (
            <div className="grid grid-cols-2 gap-4 mt-4 p-4 bg-muted/50 rounded-lg">
              <div>
                <Label className="text-sm font-medium mb-2 block">Штраф (%)</Label>
                {editingPenalty ? (
                  <div className="flex gap-2">
                    <Input
                      type="number"
                      min="0"
                      max="100"
                      step="0.1"
                      value={penaltyValue}
                      onChange={(e) => setPenaltyValue(e.target.value)}
                      className="flex-1"
                    />
                    <Button
                      size="sm"
                      onClick={() => updateEmployeePercentage('penalty', parseFloat(penaltyValue) || 0)}
                    >
                      <Save className="h-4 w-4" />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setEditingPenalty(false);
                        setPenaltyValue((selectedEmployee.penalty_percentage || 0).toString());
                      }}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                ) : (
                  <div className="flex items-center justify-between">
                    <span className="text-2xl font-bold text-red-500">
                      {(selectedEmployee.penalty_percentage || 0).toFixed(1)}%
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setEditingPenalty(true)}
                    >
                      <Edit2 className="h-4 w-4" />
                    </Button>
                  </div>
                )}
              </div>
              
              <div>
                <Label className="text-sm font-medium mb-2 block">Награда (%)</Label>
                {editingBonus ? (
                  <div className="flex gap-2">
                    <Input
                      type="number"
                      min="0"
                      max="100"
                      step="0.1"
                      value={bonusValue}
                      onChange={(e) => setBonusValue(e.target.value)}
                      className="flex-1"
                    />
                    <Button
                      size="sm"
                      onClick={() => updateEmployeePercentage('bonus', parseFloat(bonusValue) || 0)}
                    >
                      <Save className="h-4 w-4" />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setEditingBonus(false);
                        setBonusValue((selectedEmployee.bonus_percentage || 0).toString());
                      }}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                ) : (
                  <div className="flex items-center justify-between">
                    <span className="text-2xl font-bold text-green-500">
                      +{(selectedEmployee.bonus_percentage || 0).toFixed(1)}%
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setEditingBonus(true)}
                    >
                      <Edit2 className="h-4 w-4" />
                    </Button>
                  </div>
                )}
              </div>
            </div>
          )}
          
          <div className="mt-4">
            {employeeTasks.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground">
                Нет выполненных задач за этот месяц
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Задача</TableHead>
                    <TableHead className="text-right">Часы</TableHead>
                    <TableHead className="text-right">С множителем</TableHead>
                    <TableHead className="text-right">Финальные часы</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {employeeTasks.map((task) => {
                    const baseHours = task.estimated_hours || 0;
                    const withMultiplier = baseHours * hoursMultiplier;
                    const finalHours = calculateFinalHours(task, hoursMultiplier);
                    const hasOverduePenalty = task.deadline && task.completed_at && 
                      new Date(task.completed_at) > new Date(task.deadline);
                    
                    return (
                      <TableRow key={task.id}>
                        <TableCell>
                          <div>
                            <p className="font-medium">{task.title}</p>
                            {task.description && (
                              <p className="text-xs text-muted-foreground mt-1">
                                {task.description.length > 80 
                                  ? `${task.description.substring(0, 80)}...`
                                  : task.description
                                }
                              </p>
                            )}
                            {hasOverduePenalty && (
                              <p className="text-xs text-red-500 mt-1 flex items-center gap-1">
                                <AlertCircle className="h-3 w-3" />
                                Просрочено ({((new Date(task.completed_at!).getTime() - new Date(task.deadline!).getTime()) / (1000 * 60 * 60)).toFixed(1)} ч)
                              </p>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-right">
                          <span className="text-sm text-muted-foreground">
                            {baseHours.toFixed(1)} ч
                          </span>
                        </TableCell>
                        <TableCell className="text-right">
                          <span className="text-sm">
                            {withMultiplier.toFixed(1)} ч
                          </span>
                        </TableCell>
                        <TableCell className="text-right">
                          <span className={`font-bold ${finalHours < 0 ? 'text-red-500' : 'text-primary'}`}>
                            {finalHours.toFixed(1)} ч
                          </span>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
            <div className="mt-4 p-4 bg-muted/50 rounded-lg space-y-2">
              {selectedEmployee && (
                <>
                  <div className="flex justify-between items-center text-sm">
                    <span className="text-muted-foreground">Часов без штрафов/наград:</span>
                    <span className="font-medium">
                      {(selectedEmployee.totalHours / ((1 - (selectedEmployee.penalty_percentage || 0) / 100) * (1 + (selectedEmployee.bonus_percentage || 0) / 100))).toFixed(1)} ч
                    </span>
                  </div>
                  {(selectedEmployee.penalty_percentage || 0) > 0 && (
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-red-500">Штраф ({selectedEmployee.penalty_percentage}%):</span>
                      <span className="font-medium text-red-500">
                        -{(selectedEmployee.totalHours / ((1 - (selectedEmployee.penalty_percentage || 0) / 100) * (1 + (selectedEmployee.bonus_percentage || 0) / 100)) * (selectedEmployee.penalty_percentage || 0) / 100).toFixed(1)} ч
                      </span>
                    </div>
                  )}
                  {(selectedEmployee.bonus_percentage || 0) > 0 && (
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-green-600">Награда (+{selectedEmployee.bonus_percentage}%):</span>
                      <span className="font-medium text-green-600">
                        +{(selectedEmployee.totalHours / ((1 - (selectedEmployee.penalty_percentage || 0) / 100) * (1 + (selectedEmployee.bonus_percentage || 0) / 100)) * (1 - (selectedEmployee.penalty_percentage || 0) / 100) * (selectedEmployee.bonus_percentage || 0) / 100).toFixed(1)} ч
                      </span>
                    </div>
                  )}
                  <div className="pt-2 border-t">
                    <div className="flex justify-between items-center">
                      <span className="text-sm font-medium">Итого часов:</span>
                      <span className="text-lg font-bold text-primary">
                        {selectedEmployee.totalHours.toFixed(1)} ч
                      </span>
                    </div>
                  </div>
                  <div className="flex justify-between items-center mt-2 pt-2 border-t">
                    <span className="text-sm font-medium">Ожидаемая зарплата:</span>
                    <div className="flex items-center gap-2">
                      <Coins className="h-5 w-5 text-green-500" />
                      <span className="text-xl font-bold text-green-600">
                        {selectedEmployee.expectedSalary.toLocaleString('ru-RU', { maximumFractionDigits: 0 })} ₽
                      </span>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default AdminKPI;
