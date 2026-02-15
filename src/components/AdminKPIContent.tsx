import { useState, useEffect } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api } from '@/integrations/api/client';
import { useToast } from '@/hooks/use-toast';
import { TrendingUp, CheckCircle2, Clock, AlertCircle, Sparkles, Edit2, Save, X, Settings, Coins, User, Loader2, ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Switch } from '@/components/ui/switch';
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
  started_at?: string;
  estimate_on_completion?: boolean;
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

interface AdminKPIContentProps {
  currentWorkspaceId: string;
}

export const AdminKPIContent = ({ currentWorkspaceId }: AdminKPIContentProps) => {
  const { toast } = useToast();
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
  const [isInitialLoad, setIsInitialLoad] = useState(true);
  const [updatingEstimateFlag, setUpdatingEstimateFlag] = useState<string | null>(null);
  const [rerunningEstimationTaskId, setRerunningEstimationTaskId] = useState<string | null>(null);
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
  
  // Working hours state
  const [workStartHour, setWorkStartHour] = useState<number>(12);
  const [workEndHour, setWorkEndHour] = useState<number>(20);
  const [tempWorkStartHour, setTempWorkStartHour] = useState<string>('12');
  const [tempWorkEndHour, setTempWorkEndHour] = useState<string>('20');
  const [savingWorkingHours, setSavingWorkingHours] = useState(false);
  
  // Show salary toggle + Month selector
  const [showSalary, setShowSalary] = useState<boolean>(true);
  const [selectedMonth, setSelectedMonth] = useState<Date>(new Date());


  const fetchUsers = async () => {
    if (!currentWorkspaceId) return;

    try {
      const profiles = await api.get<UserProfile[]>(`/profiles/workspace/${currentWorkspaceId}`);
      const sorted = [...profiles].sort((a, b) => (a.username || '').localeCompare(b.username || ''));
      setUsers(sorted);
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
      await api.patch(`/profiles/${userId}`, {
        safety_score: safetyScore,
        safety_score_last_updated: new Date().toISOString(),
      });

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

  // Calculate working hours overdue (only counts hours within work schedule)
  const calculateWorkingHoursOverdueForPenalty = (
    deadline: Date, 
    completedAt: Date,
    workStart: number,
    workEnd: number
  ): number => {
    if (completedAt <= deadline) return 0;
    
    let totalWorkingMinutes = 0;
    const current = new Date(deadline);
    
    // Iterate minute by minute
    while (current < completedAt) {
      const hour = current.getHours();
      
      // If current hour is within working range
      if (hour >= workStart && hour < workEnd) {
        totalWorkingMinutes += 1;
      }
      
      current.setMinutes(current.getMinutes() + 1);
    }
    
    return totalWorkingMinutes / 60; // Convert to hours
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
        // Apply overdue penalty: 5% per overdue WORKING hour
        const overdueHours = calculateWorkingHoursOverdueForPenalty(
          deadline, 
          completedAt, 
          workStartHour, 
          workEndHour
        );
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
      const usersData = await api.get<UserProfile[]>(`/profiles/workspace/${currentWorkspaceId}`);
      if (usersData.length === 0) {
        setEmployeeKPIs([]);
        return;
      }

      const taskResponse = await api.post<{ items: Task[] }>('/tasks/list', {
        workspace_uuid: currentWorkspaceId,
        filters: {
          status: ['completed'],
        },
        pagination: {
          limit: 200,
          offset: 0,
        },
      });

      const tasksData = taskResponse.items.filter((task) => task.assigned_to);

      // Use selectedMonth for filtering instead of current date
      const monthStart = new Date(selectedMonth.getFullYear(), selectedMonth.getMonth(), 1);
      const monthEnd = new Date(selectedMonth.getFullYear(), selectedMonth.getMonth() + 1, 0, 23, 59, 59);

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
      // Use selectedMonth for filtering instead of current date
      const monthStart = new Date(selectedMonth.getFullYear(), selectedMonth.getMonth(), 1);
      const monthEnd = new Date(selectedMonth.getFullYear(), selectedMonth.getMonth() + 1, 0, 23, 59, 59);

      const response = await api.post<{ items: Task[] }>('/tasks/list', {
        workspace_uuid: currentWorkspaceId,
        filters: {
          assigned_to: userId,
          status: ['completed'],
        },
        sort: {
          field: 'updated_at',
          direction: 'desc',
        },
      });

      // Filter ONLY by completion date in current month
      const filteredTasks = (response.items || []).filter(t => {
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

      await api.patch(`/profiles/${selectedEmployee.user_id}`, updateData);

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

  const fetchTaskStats = async (silent = false) => {
    if (!currentWorkspaceId) return;

    try {
      if (!silent) setLoading(true);
      const response = await api.post<{ items: Task[] }>('/tasks/list', {
        workspace_uuid: currentWorkspaceId,
        sort: {
          field: 'created_at',
          direction: 'desc',
        },
        pagination: {
          limit: 200,
          offset: 0,
        },
      });

      const assignedUserIds = Array.from(
        new Set(response.items.map(t => t.assigned_to).filter(Boolean) as string[])
      );

      const profilesMap: Record<string, { username?: string }> = {};
      if (assignedUserIds.length > 0) {
        const profiles = await api.get<UserProfile[]>(`/profiles/workspace/${currentWorkspaceId}`);
        profiles.forEach(p => { profilesMap[p.user_id] = { username: p.username || 'Unknown' }; });
      }

      const tasksWithProfiles = response.items.map(t => ({
        ...t,
        profiles: t.assigned_to ? profilesMap[t.assigned_to] : undefined,
      }));

      setTasks(tasksWithProfiles as Task[]);

      const total = tasksWithProfiles.length;
      const completed = tasksWithProfiles.filter(t => t.status === 'completed').length;
      const inProgress = tasksWithProfiles.filter(t => t.status === 'in_progress').length;
      const pending = tasksWithProfiles.filter(t => t.status === 'pending').length;
      const completionRate = total > 0 ? Math.round((completed / total) * 100) : 0;
      const totalEstimatedHours = tasksWithProfiles.reduce((sum, t) => sum + (Number(t.estimated_hours) || 0), 0);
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
      setLoading(false);
      setIsInitialLoad(false);
    }
  };

  const toggleEstimateOnCompletion = async (taskId: string, enabled: boolean) => {
    if (!currentWorkspaceId) return;
    
    setUpdatingEstimateFlag(taskId);
    
    // Optimistic update
    setTasks(prev => prev.map(t => 
      t.id === taskId ? { ...t, estimate_on_completion: enabled } : t
    ));
    
    try {
      await api.post('/tasks/update', {
        workspace_uuid: currentWorkspaceId,
        task_id: taskId,
        patch: { estimate_on_completion: enabled },
      });

      toast({
        title: enabled ? "Включена автооценка" : "Отключена автооценка",
        description: enabled 
          ? "После завершения задачи время будет оценено автоматически по коммитам" 
          : "Автоматическая оценка отключена",
      });

      // Silent refresh to sync with server
      fetchTaskStats(true);
    } catch (error) {
      console.error('Error updating estimate_on_completion:', error);
      // Rollback on error
      setTasks(prev => prev.map(t => 
        t.id === taskId ? { ...t, estimate_on_completion: !enabled } : t
      ));
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось обновить настройку",
      });
    } finally {
      setUpdatingEstimateFlag(null);
    }
  };

  const rerunTaskCompletionEstimation = async (task: Task) => {
    if (!currentWorkspaceId || rerunningEstimationTaskId === task.id) return;

    setRerunningEstimationTaskId(task.id);
    try {
      const activeJob = await api.post<{
        hasActiveJob: boolean;
        jobId?: string;
        status?: string;
      }>('/edge/check-active-task-completion-estimation', {
        taskId: task.id,
      });

      if (activeJob.hasActiveJob) {
        toast({
          title: "Оценка уже выполняется",
          description: "Дождитесь завершения текущей фоновой оценки, затем попробуйте снова.",
        });
        return;
      }

      const startResult = await api.post<{
        jobId?: string;
        status?: string;
      }>('/edge/start-task-completion-estimation', {
        taskId: task.id,
        workspaceId: currentWorkspaceId,
        force: true,
      });

      toast({
        title: "Переоценка запущена",
        description: startResult.jobId
          ? `Запущена задача оценки (${startResult.jobId.slice(0, 8)}...).`
          : "Запущена новая фоновая задача оценки.",
      });

      fetchTaskStats(true);
    } catch (error: any) {
      console.error('Error rerunning task completion estimation:', error);
      const detail = error?.details?.detail || error?.message || "Не удалось запустить переоценку";
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: String(detail),
      });
    } finally {
      setRerunningEstimationTaskId(null);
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
    if (!currentWorkspaceId) return;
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
      await api.post('/tasks/update', {
        workspace_uuid: currentWorkspaceId,
        task_id: taskId,
        patch: { estimated_hours: hours },
      });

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
      await api.patch(`/profiles/${userId}`, { salary });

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
      const response = await api.get<{ 
        hours_multiplier: number; 
        work_start_hour: number; 
        work_end_hour: number;
        show_salary: boolean;
      }>(`/kpi-settings/${currentWorkspaceId}`);
      
      const multiplier = response.hours_multiplier ?? 1;
      setHoursMultiplier(multiplier);
      setTempMultiplier(multiplier.toString());
      
      const startHour = response.work_start_hour ?? 12;
      const endHour = response.work_end_hour ?? 20;
      setWorkStartHour(startHour);
      setWorkEndHour(endHour);
      setTempWorkStartHour(startHour.toString());
      setTempWorkEndHour(endHour.toString());
      
      setShowSalary(response.show_salary ?? true);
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
      await api.post(`/kpi-settings/${currentWorkspaceId}`, { 
        hours_multiplier: value,
        work_start_hour: workStartHour,
        work_end_hour: workEndHour,
      });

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

  useEffect(() => {
    // Load multiplier from database
    if (currentWorkspaceId) {
      fetchSettings();
    }
  }, [currentWorkspaceId]);

  useEffect(() => {
    if (currentWorkspaceId) {
      fetchTaskStats();
      fetchUsers();
      fetchEmployeeKPIs();
    }
  }, [hoursMultiplier, currentWorkspaceId]);

  useEffect(() => {
    if (activeTab === 'employee-kpi' && currentWorkspaceId) {
      fetchEmployeeKPIs();
    }
  }, [activeTab, hoursMultiplier, currentWorkspaceId, selectedMonth]);


  const saveWorkingHours = async () => {
    if (!currentWorkspaceId) return;
    
    const startHour = parseInt(tempWorkStartHour);
    const endHour = parseInt(tempWorkEndHour);
    
    if (startHour >= endHour) {
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Начало рабочего дня должно быть раньше конца",
      });
      return;
    }
    
    setSavingWorkingHours(true);
    try {
      await api.post(`/kpi-settings/${currentWorkspaceId}`, {
        hours_multiplier: hoursMultiplier,
        work_start_hour: startHour,
        work_end_hour: endHour,
        show_salary: showSalary,
      });
      
      setWorkStartHour(startHour);
      setWorkEndHour(endHour);
      
      toast({
        title: "Рабочее время сохранено",
        description: `Установлено: ${startHour}:00 — ${endHour}:00`,
      });
    } catch (error) {
      console.error('Error saving working hours:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось сохранить настройки рабочего времени",
      });
    } finally {
      setSavingWorkingHours(false);
    }
  };
  
  const toggleShowSalary = async (checked: boolean) => {
    if (!currentWorkspaceId) return;
    
    setShowSalary(checked);
    
    try {
      await api.post(`/kpi-settings/${currentWorkspaceId}`, {
        hours_multiplier: hoursMultiplier,
        work_start_hour: workStartHour,
        work_end_hour: workEndHour,
        show_salary: checked,
      });
      
      toast({
        title: checked ? "Отображение зарплат включено" : "Отображение зарплат отключено",
        description: checked 
          ? "Зарплаты теперь видны в KPI" 
          : "В KPI отображаются только часы работы",
      });
    } catch (error) {
      console.error('Error saving show_salary:', error);
      setShowSalary(!checked); // rollback
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось сохранить настройку",
      });
    }
  };

  const formatMonthYear = (date: Date) => {
    return date.toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' });
  };

  const goToPreviousMonth = () => {
    setSelectedMonth(prev => new Date(prev.getFullYear(), prev.getMonth() - 1, 1));
  };

  const goToNextMonth = () => {
    const now = new Date();
    const nextMonth = new Date(selectedMonth.getFullYear(), selectedMonth.getMonth() + 1, 1);
    if (nextMonth <= now) {
      setSelectedMonth(nextMonth);
    }
  };

  const isCurrentMonth = () => {
    const now = new Date();
    return selectedMonth.getMonth() === now.getMonth() && 
           selectedMonth.getFullYear() === now.getFullYear();
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
          <p className="text-muted-foreground">Загрузка...</p>
        </div>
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
                  Оценено часов
                </CardTitle>
                <Sparkles className="h-4 w-4 text-purple-500" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">
                  {(stats.totalEstimatedHours * hoursMultiplier).toFixed(0)}
                </div>
                <p className="text-xs text-muted-foreground">
                  {stats.estimatedTasks} задач оценено
                </p>
              </CardContent>
            </Card>
          </div>

          <Tabs value={activeTab} onValueChange={setActiveTab}>
            <TabsList>
              <TabsTrigger value="tasks">Оценка задач</TabsTrigger>
              <TabsTrigger value="employee-kpi">KPI сотрудников</TabsTrigger>
              <TabsTrigger value="safety-score">Балл Безопасности</TabsTrigger>
              <TabsTrigger value="working-hours">
                <Clock className="w-4 h-4 mr-2" />
                Рабочее время
              </TabsTrigger>
            </TabsList>
            
            <TabsContent value="tasks">
              <Card>
                <CardHeader>
                  <CardTitle>Оценка задач</CardTitle>
              <CardDescription>
                    Включите автоматическую оценку для задач. После завершения время будет рассчитано по коммитам.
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
                        <TableHead className="text-center">Оценить после сдачи</TableHead>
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
                              {task.started_at && (
                                <p className="text-xs text-blue-500 mt-1">
                                  Начато: {new Date(task.started_at).toLocaleString('ru-RU')}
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
                          <TableCell className="text-center [&:has([role=checkbox])]:pr-4">
                            <div className="flex w-full items-center justify-center">
                              {task.status === 'completed' ? (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={rerunningEstimationTaskId === task.id}
                                  onClick={() => rerunTaskCompletionEstimation(task)}
                                  title="Запустить оценку времени повторно"
                                >
                                  {rerunningEstimationTaskId === task.id ? (
                                    <Loader2 className="h-4 w-4 animate-spin" />
                                  ) : (
                                    <RotateCcw className="h-4 w-4" />
                                  )}
                                </Button>
                              ) : (
                                <>
                                  <Checkbox
                                    checked={task.estimate_on_completion || false}
                                    disabled={updatingEstimateFlag === task.id}
                                    onCheckedChange={(checked) =>
                                      toggleEstimateOnCompletion(task.id, checked === true)
                                    }
                                  />
                                  {updatingEstimateFlag === task.id && (
                                    <Loader2 className="h-4 w-4 ml-2 animate-spin" />
                                  )}
                                </>
                              )}
                            </div>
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
                  <div className="flex items-center justify-between">
                    <div>
                      <CardTitle>KPI сотрудников</CardTitle>
                      <CardDescription className="flex items-center gap-2 mt-2">
                        {showSalary ? "Ожидаемые зарплаты за" : "Отработанные часы за"}
                        <div className="flex items-center gap-1">
                          <Button 
                            variant="ghost" 
                            size="sm" 
                            onClick={goToPreviousMonth}
                            className="h-7 w-7 p-0"
                          >
                            <ChevronLeft className="h-4 w-4" />
                          </Button>
                          <span className="font-medium text-foreground min-w-[140px] text-center">
                            {formatMonthYear(selectedMonth)}
                          </span>
                          <Button 
                            variant="ghost" 
                            size="sm" 
                            onClick={goToNextMonth}
                            disabled={isCurrentMonth()}
                            className="h-7 w-7 p-0"
                          >
                            <ChevronRight className="h-4 w-4" />
                          </Button>
                        </div>
                      </CardDescription>
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Сотрудник</TableHead>
                        {showSalary && <TableHead className="text-right">Базовая ЗП</TableHead>}
                        {showSalary && <TableHead className="text-right">Стоимость часа</TableHead>}
                        <TableHead className="text-right">Выполнено задач</TableHead>
                        <TableHead className="text-right">Часов отработано</TableHead>
                        {showSalary && <TableHead className="text-right">Ожидаемая ЗП</TableHead>}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {employeeKPIs.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={showSalary ? 6 : 3} className="text-center text-muted-foreground">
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
                            {showSalary && (
                              <TableCell className="text-right">
                                <span className="text-sm">
                                  {kpi.salary.toLocaleString('ru-RU')} ₽
                                </span>
                              </TableCell>
                            )}
                            {showSalary && (
                              <TableCell className="text-right">
                                <span className="text-sm text-muted-foreground">
                                  {(kpi.salary / 160).toFixed(2)} ₽/ч
                                </span>
                              </TableCell>
                            )}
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
                            {showSalary && (
                              <TableCell className="text-right">
                                <div className="flex items-center justify-end gap-2">
                                  <Coins className="h-4 w-4 text-green-500" />
                                  <span className="font-bold text-lg text-green-600">
                                    {kpi.expectedSalary.toLocaleString('ru-RU', { maximumFractionDigits: 0 })} ₽
                                  </span>
                                </div>
                              </TableCell>
                            )}
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                  {showSalary && (
                    <div className="mt-4 p-4 bg-muted/50 rounded-lg space-y-2">
                      <p className="text-sm text-muted-foreground">
                        <strong>Примечание:</strong> Ожидаемая зарплата рассчитывается на основе выполненных задач за выбранный месяц. 
                        Формула: (Часы × Множитель {hoursMultiplier} × (1 - Штраф%) × (1 + Награда%)) × (Базовая ЗП / 160 часов)
                      </p>
                      <p className="text-sm text-red-500">
                        <strong>Штраф за просрочку:</strong> Если задача закрыта после дедлайна, часы уменьшаются на 5% за каждый просроченный час
                      </p>
                      <p className="text-sm text-green-600">
                        <strong>Награда за раннее закрытие:</strong> Если задача закрыта раньше срока, часы увеличиваются на 0.5% за каждый час (макс. 50%)
                      </p>
                    </div>
                  )}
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
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="working-hours">
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Clock className="h-5 w-5" />
                    Настройки KPI
                  </CardTitle>
                  <CardDescription>
                    Рабочее время и отображение зарплат
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-6">
                  {/* Show Salary Toggle */}
                  <div className="flex items-center justify-between p-4 border rounded-lg">
                    <div className="space-y-0.5">
                      <Label className="text-base font-medium">Считать зарплату?</Label>
                      <p className="text-sm text-muted-foreground">
                        Когда отключено, в KPI отображаются только часы работы без денежных расчётов
                      </p>
                    </div>
                    <Switch
                      checked={showSalary}
                      onCheckedChange={toggleShowSalary}
                    />
                  </div>
                  
                  <div className="border-t pt-6">
                    <h4 className="text-sm font-medium mb-4">Рабочее время</h4>
                    <p className="text-sm text-muted-foreground mb-4">
                      Штрафы за просрочку задач начисляются только в рабочие часы
                    </p>
                    <div className="grid grid-cols-2 gap-6">
                      <div className="space-y-2">
                        <Label>Начало рабочего дня</Label>
                        <Select 
                          value={tempWorkStartHour} 
                          onValueChange={setTempWorkStartHour}
                        >
                          <SelectTrigger>
                            <SelectValue placeholder="Выберите час" />
                          </SelectTrigger>
                          <SelectContent>
                            {Array.from({ length: 24 }, (_, i) => (
                              <SelectItem key={i} value={i.toString()}>
                                {i.toString().padStart(2, '0')}:00
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-2">
                        <Label>Конец рабочего дня</Label>
                        <Select 
                          value={tempWorkEndHour} 
                          onValueChange={setTempWorkEndHour}
                        >
                          <SelectTrigger>
                            <SelectValue placeholder="Выберите час" />
                          </SelectTrigger>
                          <SelectContent>
                            {Array.from({ length: 24 }, (_, i) => i + 1).map((hour) => (
                              <SelectItem key={hour} value={hour.toString()}>
                                {hour.toString().padStart(2, '0')}:00
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                  </div>
                  
                  <div className="bg-muted/50 rounded-lg p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium">Текущий рабочий день:</span>
                      <span className="text-lg font-bold text-primary">
                        {workStartHour.toString().padStart(2, '0')}:00 — {workEndHour.toString().padStart(2, '0')}:00
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium">Продолжительность:</span>
                      <span className="text-lg font-bold">
                        {workEndHour - workStartHour} часов
                      </span>
                    </div>
                    <div className="border-t pt-3 mt-3">
                      <p className="text-sm text-muted-foreground">
                        <strong>Пример:</strong> Если задача просрочена на 2 рабочих часа, 
                        штраф составит 5% × 2 = 10% от времени задачи.
                      </p>
                    </div>
                  </div>
                  
                  <Button 
                    onClick={saveWorkingHours} 
                    disabled={savingWorkingHours}
                  >
                    {savingWorkingHours ? (
                      <>
                        <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                        Сохранение...
                      </>
                    ) : (
                      <>
                        <Save className="h-4 w-4 mr-2" />
                        Сохранить рабочее время
                      </>
                    )}
                  </Button>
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
                    const baseHours = Number(task.estimated_hours) || 0;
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

export default AdminKPIContent;
