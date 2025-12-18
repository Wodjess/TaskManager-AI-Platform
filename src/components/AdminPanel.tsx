import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Calendar } from '@/components/ui/calendar';
import { format } from 'date-fns';
import { cn } from '@/lib/utils';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { Plus, Users, CheckCircle2, Clock, Play, UserCog, Shield, Edit, CalendarIcon, Filter, ArrowUpDown, ChevronDown, Trash2, Key, RotateCcw, FileText, PenTool, Timer, Cpu, UserPlus, Mail } from 'lucide-react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import TaskCard from './TaskCard';
import TaskCanvas from './TaskCanvas';
import { VerificationReview } from './VerificationReview';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

import { DailySummary } from './DailySummary';
import { AIWriterTab } from './AIWriterTab';
import { AutoTimeTab } from './AutoTimeTab';
import { ModelsTab } from './ModelsTab';

interface User {
  id: string;
  username: string;
  full_name: string;
  email: string;
  role: 'admin' | 'user' | 'workspace_admin' | 'workspace_user';
}

interface Task {
  id: string;
  title: string;
  description?: string;
  status: 'pending' | 'in_progress' | 'completed';
  priority: number;
  deadline?: string;
  created_at: string;
  assigned_to?: string;
  canvas_nodes?: any[];
  canvas_edges?: any[];
  workspace_id?: string;
  profiles?: {
    username: string;
    full_name: string;
  };
}

interface Workspace {
  id: string;
  name: string;
}

const AdminPanel = () => {
  const navigate = useNavigate();
  const [users, setUsers] = useState<User[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [currentWorkspace, setCurrentWorkspace] = useState<Workspace | null>(null);
  const [isCreateDialogOpen, setIsCreateDialogOpen] = useState(false);
  const [isEditDialogOpen, setIsEditDialogOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [deletingTask, setDeletingTask] = useState<Task | null>(null);
  const [deleteDialogUser, setDeleteDialogUser] = useState<User | null>(null);
  const [passwordDialogUser, setPasswordDialogUser] = useState<User | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [editUsernameDialogUser, setEditUsernameDialogUser] = useState<User | null>(null);
  const [newUsername, setNewUsername] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [isUsersTableOpen, setIsUsersTableOpen] = useState(true);
  const [isAllTasksOpen, setIsAllTasksOpen] = useState(true);
  const [isCompletedTasksOpen, setIsCompletedTasksOpen] = useState(false);
  const [filterUser, setFilterUser] = useState('all');
  const [sortBy, setSortBy] = useState('priority');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [newTaskCanvas, setNewTaskCanvas] = useState<{ nodes: any[], edges: any[] }>({ nodes: [], edges: [] });
  const [editTaskCanvas, setEditTaskCanvas] = useState<{ nodes: any[], edges: any[] }>({ nodes: [], edges: [] });
  
  // Invitation state
  const [isInviteDialogOpen, setIsInviteDialogOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  
  // Loading states for each tab
  const [isManagementLoading, setIsManagementLoading] = useState(true);
  const [isVerificationLoading, setIsVerificationLoading] = useState(true);
  const [isKpiLoading, setIsKpiLoading] = useState(true);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState(5);
  const [deadline, setDeadline] = useState<Date | undefined>();
  const [assignedTo, setAssignedTo] = useState('');

  const { toast } = useToast();

  // Fetch current user's workspace first
  const fetchCurrentWorkspace = async () => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return null;

      // Get user's workspace membership
      const { data: membership, error } = await supabase
        .from('workspace_members')
        .select('workspace_id, workspaces(id, name)')
        .eq('user_id', user.id)
        .limit(1)
        .maybeSingle();

      if (error) throw error;

      if (membership && membership.workspaces) {
        const workspace = membership.workspaces as unknown as Workspace;
        setCurrentWorkspace(workspace);
        return workspace.id;
      }
      return null;
    } catch (error) {
      console.error('Error fetching workspace:', error);
      return null;
    }
  };

  // Preload all data when component mounts
  useEffect(() => {
    const loadAllData = async () => {
      setIsManagementLoading(true);
      const workspaceId = await fetchCurrentWorkspace();
      if (workspaceId) {
        await Promise.all([fetchUsers(workspaceId), fetchTasks(workspaceId)]);
      }
      setIsManagementLoading(false);
      setIsVerificationLoading(false);
      setIsKpiLoading(false);
    };

    loadAllData();
  }, []);

  const fetchUsers = async (workspaceId?: string) => {
    const wsId = workspaceId || currentWorkspace?.id;
    if (!wsId) return;
    
    try {
      // Get workspace members
      const { data: members, error: membersError } = await supabase
        .from('workspace_members')
        .select('user_id, role')
        .eq('workspace_id', wsId);

      if (membersError) throw membersError;

      if (!members || members.length === 0) {
        setUsers([]);
        return;
      }

      const userIds = members.map(m => m.user_id);

      // Get profiles for workspace members
      const { data: profiles, error: profilesError } = await supabase
        .from('profiles')
        .select('user_id, username, full_name')
        .in('user_id', userIds);

      if (profilesError) throw profilesError;

      // Combine data
      const usersData = members.map((member) => {
        const profile = profiles?.find(p => p.user_id === member.user_id);
        return {
          id: member.user_id,
          username: profile?.username || 'Unknown',
          full_name: profile?.full_name || 'Unknown',
          email: 'Hidden',
          role: member.role as 'admin' | 'user' | 'workspace_admin' | 'workspace_user',
        };
      });

      setUsers(usersData);
    } catch (error) {
      console.error('Error fetching users:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось загрузить пользователей",
      });
    }
  };

  const handleRoleChange = async (userId: string, newRole: 'workspace_admin' | 'workspace_user') => {
    if (!currentWorkspace) return;
    
    try {
      const { error } = await supabase
        .from('workspace_members')
        .update({ role: newRole })
        .eq('user_id', userId)
        .eq('workspace_id', currentWorkspace.id);

      if (error) throw error;

      toast({
        title: "Роль изменена",
        description: `Роль пользователя успешно изменена на ${newRole === 'workspace_admin' ? 'администратора' : 'пользователя'}`,
      });

      fetchUsers(); // Refresh users list
    } catch (error) {
      console.error('Error updating user role:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось изменить роль пользователя",
      });
    }
  };

  const handleDeleteUser = async () => {
    if (!deleteDialogUser) return;
    
    setIsLoading(true);
    try {
      console.log('Attempting to delete user:', deleteDialogUser.id);
      
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('Не авторизован');

      console.log('Session found, calling delete-user function');
      
      const { data, error } = await supabase.functions.invoke('delete-user', {
        body: { userId: deleteDialogUser.id },
        headers: {
          Authorization: `Bearer ${session.access_token}`,
        },
      });

      console.log('Function response:', { data, error });

      if (error) {
        console.error('Function returned error:', error);
        // Show the actual response data to debug
        console.log('Response data:', data);
        throw error;
      }

      console.log('Function success, response data:', data);

      toast({
        title: "Пользователь удален",
        description: "Пользователь и все его данные успешно удалены",
      });

      setDeleteDialogUser(null);
      fetchUsers(); // Refresh users list
      fetchTasks(); // Refresh tasks as some may be unassigned now
    } catch (error) {
      console.error('Error deleting user:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось удалить пользователя",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleChangePassword = async () => {
    if (!passwordDialogUser || !newPassword) return;
    
    setIsLoading(true);
    try {
      console.log('Attempting to change password for user:', passwordDialogUser.id);
      
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('Не авторизован');

      console.log('Session found, calling change-user-password function');
      
      const { data, error } = await supabase.functions.invoke('change-user-password', {
        body: { userId: passwordDialogUser.id, newPassword },
        headers: {
          Authorization: `Bearer ${session.access_token}`,
        },
      });

      console.log('Function response:', { data, error });

      if (error) {
        console.error('Function returned error:', error);
        // Show the actual response data to debug
        console.log('Response data:', data);
        throw error;
      }

      console.log('Function success, response data:', data);

      toast({
        title: "Пароль изменен",
        description: "Пароль пользователя успешно изменен",
      });

      setPasswordDialogUser(null);
      setNewPassword('');
    } catch (error) {
      console.error('Error changing password:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось изменить пароль",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleChangeUsername = async () => {
    if (!editUsernameDialogUser || !newUsername.trim()) return;
    
    // Проверка: если ник не изменился
    if (newUsername.trim() === editUsernameDialogUser.username) {
      setEditUsernameDialogUser(null);
      setNewUsername('');
      return;
    }
    
    setIsLoading(true);
    try {
      const { error } = await supabase
        .from('profiles')
        .update({ username: newUsername.trim() })
        .eq('user_id', editUsernameDialogUser.id);

      if (error) {
        // Проверяем ошибку уникальности
        if (error.code === '23505' || error.message?.includes('unique') || error.message?.includes('duplicate')) {
          toast({
            variant: "destructive",
            title: "Ошибка",
            description: "Этот ник уже занят",
          });
          return;
        }
        throw error;
      }

      toast({
        title: "Никнейм изменен",
        description: `Никнейм успешно изменен на "${newUsername}"`,
      });

      setEditUsernameDialogUser(null);
      setNewUsername('');
      await fetchUsers(); // Обновляем список пользователей
    } catch (error) {
      console.error('Error changing username:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось изменить никнейм",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const fetchTasks = async (workspaceId?: string) => {
    const wsId = workspaceId || currentWorkspace?.id;
    if (!wsId) return;
    
    try {
      // Get tasks for this workspace
      const { data: tasksData, error: tasksError } = await supabase
        .from('tasks')
        .select(`
          id,
          title,
          description,
          status,
          priority,
          deadline,
          created_at,
          assigned_to,
          canvas_nodes,
          canvas_edges,
          workspace_id
        `)
        .eq('workspace_id', wsId)
        .order('priority', { ascending: false })
        .order('created_at', { ascending: false });

      if (tasksError) throw tasksError;

      if (!tasksData || tasksData.length === 0) {
        setTasks([]);
        return;
      }

      // Get unique assigned user IDs
      const assignedUserIds = [...new Set(tasksData
        .map(task => task.assigned_to)
        .filter(Boolean))] as string[];

      // Get profiles for assigned users
      const profilesMap: Record<string, { username: string; full_name: string }> = {};
      
      if (assignedUserIds.length > 0) {
        const { data: profiles, error: profilesError } = await supabase
          .from('profiles')
          .select('user_id, username, full_name')
          .in('user_id', assignedUserIds);

        if (profilesError) throw profilesError;

        profiles?.forEach(profile => {
          profilesMap[profile.user_id] = {
            username: profile.username || 'Unknown',
            full_name: profile.full_name || 'Unknown',
          };
        });
      }

      // Combine tasks with profiles
      const tasksWithProfiles = tasksData.map(task => ({
        ...task,
        profiles: task.assigned_to ? profilesMap[task.assigned_to] : undefined,
      }));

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

  const handleCreateTask = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!currentWorkspace) {
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Workspace не найден",
      });
      return;
    }
    
    setIsLoading(true);

    const formData = new FormData(e.currentTarget);
    const title = formData.get('title') as string;
    const description = formData.get('description') as string;
    const assignedTo = formData.get('assignedTo') as string;
    const priority = parseInt(formData.get('priority') as string) || 5;
    const deadlineStr = formData.get('deadline') as string;
    const deadline = deadlineStr ? new Date(deadlineStr).toISOString() : null;

    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Пользователь не авторизован');

      const { error } = await supabase
        .from('tasks')
        .insert({
          title,
          description: description || null,
          priority,
          deadline,
          assigned_to: assignedTo || null,
          assigned_by: user.id,
          workspace_id: currentWorkspace.id,
          canvas_nodes: newTaskCanvas.nodes.length > 0 ? newTaskCanvas.nodes : null,
          canvas_edges: newTaskCanvas.edges.length > 0 ? newTaskCanvas.edges : null,
        });

      if (error) throw error;

      toast({
        title: "Задача создана",
        description: "Новая задача успешно добавлена",
      });

      setIsCreateDialogOpen(false);
      setNewTaskCanvas({ nodes: [], edges: [] });
      fetchTasks();
      (e.target as HTMLFormElement).reset();
    } catch (error) {
      console.error('Error creating task:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось создать задачу",
      });
    } finally {
      setIsLoading(false);
    }
  };
  
  const handleInviteUser = async () => {
    if (!currentWorkspace || !inviteEmail.trim()) return;
    
    setIsLoading(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Не авторизован');

      // Check if invitation already exists
      const { data: existing } = await supabase
        .from('invitations')
        .select('id')
        .eq('email', inviteEmail.toLowerCase())
        .eq('workspace_id', currentWorkspace.id)
        .is('used_at', null)
        .maybeSingle();

      if (existing) {
        toast({
          variant: "destructive",
          title: "Ошибка",
          description: "Приглашение для этого email уже существует",
        });
        return;
      }

      const { error } = await supabase
        .from('invitations')
        .insert({
          email: inviteEmail.toLowerCase(),
          workspace_id: currentWorkspace.id,
          role: 'workspace_user',
          invited_by: user.id,
        });

      if (error) throw error;

      toast({
        title: "Приглашение отправлено",
        description: `Приглашение для ${inviteEmail} создано. Пользователь может зарегистрироваться.`,
      });

      setIsInviteDialogOpen(false);
      setInviteEmail('');
    } catch (error) {
      console.error('Error inviting user:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось создать приглашение",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleEditTask = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editingTask) return;
    
    setIsLoading(true);

    const formData = new FormData(e.currentTarget);
    const title = formData.get('title') as string;
    const description = formData.get('description') as string;
    const assignedTo = formData.get('assignedTo') as string;
    const priority = parseInt(formData.get('priority') as string) || 5;
    const deadlineStr = formData.get('deadline') as string;
    const deadline = deadlineStr ? new Date(deadlineStr).toISOString() : null;

    const wasAssigneeChanged = editingTask.assigned_to !== assignedTo;
    const oldAssignee = editingTask.profiles?.username;
    const newAssignee = users.find(u => u.id === assignedTo)?.username;

    try {
      const { error } = await supabase
        .from('tasks')
        .update({
          title,
          description: description || null,
          priority,
          deadline,
          assigned_to: assignedTo || null,
          canvas_nodes: editTaskCanvas.nodes.length > 0 ? editTaskCanvas.nodes : null,
          canvas_edges: editTaskCanvas.edges.length > 0 ? editTaskCanvas.edges : null,
        })
        .eq('id', editingTask.id);

      if (error) throw error;

      let toastMessage = "Задача успешно изменена";
      if (wasAssigneeChanged) {
        if (oldAssignee && newAssignee) {
          toastMessage = `Задача переназначена с ${oldAssignee} на ${newAssignee}`;
        } else if (newAssignee) {
          toastMessage = `Задача назначена пользователю ${newAssignee}`;
        } else if (oldAssignee) {
          toastMessage = `Задача снята с пользователя ${oldAssignee}`;
        }
      }

      toast({
        title: "Задача обновлена",
        description: toastMessage,
      });

      setIsEditDialogOpen(false);
      setEditingTask(null);
      setEditTaskCanvas({ nodes: [], edges: [] });
      fetchTasks();
    } catch (error) {
      console.error('Error updating task:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось обновить задачу",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleDeleteTask = async () => {
    if (!deletingTask) return;
    setIsLoading(true);

    try {
      const { error } = await supabase
        .from('tasks')
        .delete()
        .eq('id', deletingTask.id);

      if (error) throw error;

      toast({
        title: "Задача удалена",
        description: "Задача успешно удалена",
      });

      setIsDeleteDialogOpen(false);
      setDeletingTask(null);
      await fetchTasks();
    } catch (error) {
      console.error('Error deleting task:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось удалить задачу",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleStatusChange = async (taskId: string, newStatus: string) => {
    try {
      setIsLoading(true);
      const { error } = await supabase
        .from('tasks')
        .update({ 
          status: newStatus,
          completed_at: newStatus === 'completed' ? new Date().toISOString() : null
        })
        .eq('id', taskId);

      if (error) throw error;

      toast({
        title: "Статус изменен",
        description: "Статус задачи успешно изменен",
      });

      await fetchTasks(); // Refresh tasks to update the view
    } catch (error) {
      console.error('Error updating task status:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось изменить статус задачи",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const getFilteredAndSortedTasks = () => {
    let filteredTasks = tasks.filter(task => task.status !== 'completed'); // Исключаем выполненные задачи

    // Фильтрация по пользователю
    if (filterUser !== 'all') {
      if (filterUser === 'unassigned') {
        filteredTasks = filteredTasks.filter(task => !task.assigned_to);
      } else {
        filteredTasks = filteredTasks.filter(task => task.assigned_to === filterUser);
      }
    }

    // Сортировка
    const sortedTasks = [...filteredTasks].sort((a, b) => {
      let aValue, bValue;
      
      switch (sortBy) {
        case 'priority':
          aValue = a.priority;
          bValue = b.priority;
          break;
        case 'created_at':
          aValue = new Date(a.created_at).getTime();
          bValue = new Date(b.created_at).getTime();
          break;
        case 'deadline':
          aValue = a.deadline ? new Date(a.deadline).getTime() : 0;
          bValue = b.deadline ? new Date(b.deadline).getTime() : 0;
          break;
        case 'assignee':
          aValue = a.profiles?.username || 'zzz'; // Несортированные внизу
          bValue = b.profiles?.username || 'zzz';
          break;
        default:
          return 0;
      }

      if (typeof aValue === 'string' && typeof bValue === 'string') {
        return sortOrder === 'asc' 
          ? aValue.localeCompare(bValue)
          : bValue.localeCompare(aValue);
      }

      return sortOrder === 'asc' ? aValue - bValue : bValue - aValue;
    });

    return sortedTasks;
  };

  const getTaskStats = () => {
    const filteredTasks = getFilteredAndSortedTasks();
    const total = filteredTasks.length;
    const completed = tasks.filter(t => t.status === 'completed').length; // Считаем из всех задач
    const inProgress = filteredTasks.filter(t => t.status === 'in_progress').length;
    const pending = filteredTasks.filter(t => t.status === 'pending').length;

    return { total, completed, inProgress, pending };
  };

  const stats = getTaskStats();
  const filteredAndSortedTasks = getFilteredAndSortedTasks();

  const getCompletedTasks = () => {
    let completedTasks = tasks.filter(task => task.status === 'completed');
    
    // Применяем фильтр по пользователю
    if (filterUser !== 'all') {
      if (filterUser === 'unassigned') {
        completedTasks = completedTasks.filter(task => !task.assigned_to);
      } else {
        completedTasks = completedTasks.filter(task => task.assigned_to === filterUser);
      }
    }
    
    // Сортируем в хронологическом порядке по дате завершения (самые свежие сверху)
    return completedTasks.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  };

  const completedTasks = getCompletedTasks();

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold">Административная панель</h1>
          <p className="text-muted-foreground">
            {currentWorkspace ? `Workspace: ${currentWorkspace.name}` : 'Управление задачами и пользователями'}
          </p>
        </div>
      </div>

      <Tabs defaultValue="management" className="w-full">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 mb-6">
          <TabsList className="grid grid-cols-4 lg:grid-cols-8 w-full lg:w-auto lg:max-w-7xl">
            <TabsTrigger value="management">Задачи</TabsTrigger>
            <TabsTrigger value="users">Пользователи</TabsTrigger>
            <TabsTrigger value="verification">Проверка ТЗ</TabsTrigger>
            <TabsTrigger value="kpi">KPI</TabsTrigger>
            <TabsTrigger value="daily-summary">Итоги дня</TabsTrigger>
            
            <TabsTrigger value="ai-writer">AI Писатель</TabsTrigger>
            <TabsTrigger value="auto-time">Авто Время</TabsTrigger>
            <TabsTrigger value="models">Модели</TabsTrigger>
          </TabsList>

          <div className="flex items-center gap-2 flex-shrink-0">
            {/* Invite User Button */}
            <Dialog open={isInviteDialogOpen} onOpenChange={setIsInviteDialogOpen}>
              <DialogTrigger asChild>
                <Button variant="outline">
                  <UserPlus className="w-4 h-4 mr-2" />
                  Пригласить
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Пригласить исполнителя</DialogTitle>
                  <DialogDescription>
                    Введите email пользователя для приглашения в workspace "{currentWorkspace?.name}"
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="inviteEmail">Email</Label>
                    <Input
                      id="inviteEmail"
                      type="email"
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      placeholder="example@mail.com"
                      required
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button 
                      variant="outline" 
                      onClick={() => {
                        setIsInviteDialogOpen(false);
                        setInviteEmail('');
                      }}
                      disabled={isLoading}
                    >
                      Отмена
                    </Button>
                    <Button 
                      onClick={handleInviteUser}
                      disabled={isLoading || !inviteEmail.trim()}
                    >
                      <Mail className="w-4 h-4 mr-2" />
                      {isLoading ? 'Отправка...' : 'Отправить приглашение'}
                    </Button>
                  </div>
                </div>
              </DialogContent>
            </Dialog>
            
            <Dialog open={isCreateDialogOpen} onOpenChange={setIsCreateDialogOpen}>
              <DialogTrigger asChild>
                <Button variant="secondary" className="bg-muted text-muted-foreground hover:bg-muted/80">
                  <Plus className="w-4 h-4 mr-2" />
                  Создать задачу
                </Button>
              </DialogTrigger>
            <DialogContent className="max-w-[90vw] max-h-[90vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>Создать новую задачу</DialogTitle>
                <DialogDescription>
                  Заполните информацию для создания новой задачи
                </DialogDescription>
              </DialogHeader>
              <form onSubmit={handleCreateTask} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="title">Название задачи</Label>
                  <Input
                    id="title"
                    name="title"
                    placeholder="Введите название задачи"
                    required
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="description">Описание</Label>
                  <Textarea
                    id="description"
                    name="description"
                    placeholder="Введите описание задачи (необязательно)"
                    rows={3}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="priority">Приоритет (0-10)</Label>
                  <Select name="priority" defaultValue="5">
                    <SelectTrigger>
                      <SelectValue placeholder="Выберите приоритет" />
                    </SelectTrigger>
                    <SelectContent>
                      {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((priority) => (
                        <SelectItem key={priority} value={priority.toString()}>
                          {priority} - {priority >= 8 ? 'Высокий' : priority >= 6 ? 'Средний' : priority >= 4 ? 'Низкий' : 'Очень низкий'}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="deadline">Дедлайн</Label>
                  <Input
                    id="deadline"
                    name="deadline"
                    type="datetime-local"
                    placeholder="Выберите дедлайн (необязательно)"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="assignedTo">Назначить пользователю</Label>
                  <Select name="assignedTo">
                    <SelectTrigger>
                      <SelectValue placeholder="Выберите пользователя (необязательно)" />
                    </SelectTrigger>
                    <SelectContent>
                      {users.map((user) => (
                        <SelectItem key={user.id} value={user.id}>
                          {user.username} ({user.full_name})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>Canvas (необязательно)</Label>
                  <TaskCanvas
                    canvasNodes={[]}
                    canvasEdges={[]}
                    isEditable={true}
                    onCanvasChange={(nodes, edges) => {
                      setNewTaskCanvas({ nodes, edges });
                    }}
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <Button 
                    type="button" 
                    variant="outline" 
                    onClick={() => setIsCreateDialogOpen(false)}
                  >
                    Отмена
                  </Button>
                  <Button type="submit" disabled={isLoading}>
                    {isLoading ? 'Создание...' : 'Создать задачу'}
                  </Button>
                </div>
              </form>
            </DialogContent>
          </Dialog>
          </div>
        </div>

        {/* Edit Task Dialog */}
        <Dialog open={isEditDialogOpen} onOpenChange={setIsEditDialogOpen}>
          <DialogContent className="max-w-[90vw] max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Редактировать задачу</DialogTitle>
              <DialogDescription>
                Измените информацию о задаче
              </DialogDescription>
            </DialogHeader>
            {editingTask && (
              <form onSubmit={handleEditTask} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="edit-title">Название задачи</Label>
                  <Input
                    id="edit-title"
                    name="title"
                    defaultValue={editingTask.title}
                    placeholder="Введите название задачи"
                    required
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-description">Описание</Label>
                  <Textarea
                    id="edit-description"
                    name="description"
                    defaultValue={editingTask.description || ''}
                    placeholder="Введите описание задачи (необязательно)"
                    rows={3}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-priority">Приоритет (0-10)</Label>
                  <Select name="priority" defaultValue={editingTask.priority.toString()}>
                    <SelectTrigger>
                      <SelectValue placeholder="Выберите приоритет" />
                    </SelectTrigger>
                    <SelectContent>
                      {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((priority) => (
                        <SelectItem key={priority} value={priority.toString()}>
                          {priority} - {priority >= 8 ? 'Высокий' : priority >= 6 ? 'Средний' : priority >= 4 ? 'Низкий' : 'Очень низкий'}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-deadline">Дедлайн</Label>
                  <Input
                    id="edit-deadline"
                    name="deadline"
                    type="datetime-local"
                    defaultValue={editingTask.deadline ? new Date(editingTask.deadline).toISOString().slice(0, -1) : ''}
                    placeholder="Выберите дедлайн (необязательно)"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-assignedTo">Назначить пользователю</Label>
                  <Select name="assignedTo" defaultValue={editingTask.assigned_to || undefined}>
                    <SelectTrigger>
                      <SelectValue placeholder="Выберите пользователя (необязательно)" />
                    </SelectTrigger>
                    <SelectContent>
                      {users.map((user) => (
                        <SelectItem key={user.id} value={user.id}>
                          {user.username} ({user.full_name})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>Canvas (необязательно)</Label>
                  <TaskCanvas
                    canvasNodes={editingTask.canvas_nodes || []}
                    canvasEdges={editingTask.canvas_edges || []}
                    isEditable={true}
                    onCanvasChange={(nodes, edges) => {
                      setEditTaskCanvas({ nodes, edges });
                    }}
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <Button 
                    type="button" 
                    variant="outline" 
                    onClick={() => setIsEditDialogOpen(false)}
                  >
                    Отмена
                  </Button>
                  <Button type="submit" disabled={isLoading}>
                    {isLoading ? 'Сохранение...' : 'Сохранить изменения'}
                  </Button>
                </div>
              </form>
            )}
          </DialogContent>
        </Dialog>

        {/* Delete Task Confirmation Dialog */}
        <Dialog open={isDeleteDialogOpen} onOpenChange={setIsDeleteDialogOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Подтверждение удаления задачи</DialogTitle>
              <DialogDescription>
                Вы действительно хотите удалить задачу "{deletingTask?.title}"?
                <br />
                <strong className="text-destructive">Это действие нельзя отменить!</strong>
              </DialogDescription>
            </DialogHeader>
            <div className="flex justify-end gap-2 pt-4">
              <Button 
                variant="outline" 
                onClick={() => {
                  setIsDeleteDialogOpen(false);
                  setDeletingTask(null);
                }}
                disabled={isLoading}
              >
                Отмена
              </Button>
              <Button 
                variant="destructive" 
                onClick={handleDeleteTask}
                disabled={isLoading}
              >
                {isLoading ? 'Удаление...' : 'Удалить задачу'}
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        <TabsContent value="management" className="space-y-6 mt-6">
          {isManagementLoading ? (
            <div className="flex items-center justify-center py-12">
              <div className="text-center">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
                <p className="text-muted-foreground">Загрузка данных управления...</p>
              </div>
            </div>
          ) : (
            <>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Всего задач</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{stats.total}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Выполнено</CardTitle>
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-emerald-600">{stats.completed}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">В работе</CardTitle>
            <Play className="h-4 w-4 text-blue-400" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-blue-400">{stats.inProgress}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Ожидает</CardTitle>
            <Clock className="h-4 w-4 text-slate-600" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-slate-600">{stats.pending}</div>
          </CardContent>
        </Card>
      </div>

      {/* All Tasks Section */}
      <Card>
        <Collapsible open={isAllTasksOpen} onOpenChange={setIsAllTasksOpen}>
          <CollapsibleTrigger asChild>
            <CardHeader className="cursor-pointer hover:bg-muted/50 transition-colors">
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle>Все задачи</CardTitle>
                  <CardDescription>
                    Список всех созданных задач с их статусами
                  </CardDescription>
                </div>
                <div className="flex items-center gap-4">
                  {/* Filters and Sorting */}
                  {isAllTasksOpen && (
                    <>
                      <div className="flex items-center gap-2">
                        <Filter className="h-4 w-4 text-muted-foreground" />
                        <Select value={filterUser} onValueChange={setFilterUser}>
                          <SelectTrigger className="w-48">
                            <SelectValue placeholder="Фильтр по пользователю" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="all">Все пользователи</SelectItem>
                            <SelectItem value="unassigned">Не назначенные</SelectItem>
                            {users.map((user) => (
                              <SelectItem key={user.id} value={user.id}>
                                {user.username} ({user.full_name})
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      
                      <div className="flex items-center gap-2">
                        <ArrowUpDown className="h-4 w-4 text-muted-foreground" />
                        <Select value={sortBy} onValueChange={(value: any) => setSortBy(value)}>
                          <SelectTrigger className="w-40">
                            <SelectValue placeholder="Сортировка" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="priority">По приоритету</SelectItem>
                            <SelectItem value="created_at">По дате создания</SelectItem>
                            <SelectItem value="deadline">По дедлайну</SelectItem>
                            <SelectItem value="assignee">По исполнителю</SelectItem>
                          </SelectContent>
                        </Select>
                        
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc');
                          }}
                        >
                          {sortOrder === 'asc' ? '↑' : '↓'}
                        </Button>
                      </div>
                    </>
                  )}
                  <ChevronDown className={cn(
                    "w-5 h-5 transition-transform duration-200",
                    isAllTasksOpen && "rotate-180"
                  )} />
                </div>
              </div>
            </CardHeader>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <CardContent>
              <div className="space-y-4">
                {tasks.length === 0 ? (
                  <p className="text-center text-muted-foreground py-8">
                    Задач пока нет. Создайте первую задачу!
                  </p>
                ) : filteredAndSortedTasks.length === 0 ? (
                  <p className="text-center text-muted-foreground py-8">
                    Задачи не найдены с выбранными фильтрами.
                  </p>
                ) : (
                  filteredAndSortedTasks.map((task) => (
                    <TaskCard 
                      key={task.id} 
                      task={task} 
                      showAssignee={true}
                      isAdmin={true}
                      onStatusChange={handleStatusChange}
                      onEditTask={(task) => {
                        setEditingTask(task);
                        setEditTaskCanvas({ 
                          nodes: task.canvas_nodes || [], 
                          edges: task.canvas_edges || [] 
                        });
                        setIsEditDialogOpen(true);
                      }}
                      onDeleteTask={(task) => {
                        setDeletingTask(task);
                        setIsDeleteDialogOpen(true);
                      }}
                    />
                  ))
                )}
              </div>
            </CardContent>
          </CollapsibleContent>
        </Collapsible>
      </Card>

      {/* Completed Tasks Table */}
      <Card>
        <Collapsible open={isCompletedTasksOpen} onOpenChange={setIsCompletedTasksOpen}>
          <CollapsibleTrigger asChild>
            <CardHeader className="cursor-pointer hover:bg-muted/50 transition-colors">
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <CheckCircle2 className="w-5 h-5" />
                    Выполненные задачи
                  </CardTitle>
                  <CardDescription>
                    Просмотр всех завершенных задач ({completedTasks.length})
                  </CardDescription>
                </div>
                <ChevronDown className={cn(
                  "w-5 h-5 transition-transform duration-200",
                  isCompletedTasksOpen && "rotate-180"
                )} />
              </div>
            </CardHeader>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <CardContent>
              {completedTasks.length === 0 ? (
                <p className="text-center text-muted-foreground py-8">
                  Нет выполненных задач
                </p>
              ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Задача</TableHead>
                        <TableHead>Исполнитель</TableHead>
                        <TableHead>Приоритет</TableHead>
                        <TableHead>Дата создания</TableHead>
                        <TableHead>Дедлайн</TableHead>
                        <TableHead className="text-right">Действия</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {completedTasks.map((task) => (
                        <TableRow key={task.id}>
                          <TableCell>
                            <div>
                              <div className="font-medium">{task.title}</div>
                              {task.description && (
                                <div className="text-sm text-muted-foreground mt-1">
                                  {task.description.length > 100 
                                    ? `${task.description.substring(0, 100)}...`
                                    : task.description
                                  }
                                </div>
                              )}
                            </div>
                          </TableCell>
                          <TableCell>
                            {task.profiles ? (
                              <div>
                                <div className="font-medium">{task.profiles.username}</div>
                                <div className="text-sm text-muted-foreground">
                                  {task.profiles.full_name}
                                </div>
                              </div>
                            ) : (
                              <span className="text-muted-foreground">Не назначен</span>
                            )}
                          </TableCell>
                          <TableCell>
                            <Badge variant={
                              task.priority >= 8 ? 'destructive' : 
                              task.priority >= 6 ? 'default' : 
                              'secondary'
                            }>
                              {task.priority}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            {format(new Date(task.created_at), 'dd.MM.yyyy HH:mm')}
                          </TableCell>
                          <TableCell>
                            {task.deadline ? (
                              <span className={cn(
                                new Date(task.deadline) < new Date() ? 'text-destructive' : 'text-muted-foreground'
                              )}>
                                {format(new Date(task.deadline), 'dd.MM.yyyy HH:mm')}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">Не установлен</span>
                            )}
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="flex items-center justify-end gap-2">
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => handleStatusChange(task.id, 'pending')}
                                disabled={isLoading}
                              >
                                <RotateCcw className="h-4 w-4" />
                              </Button>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  setEditingTask(task);
                                  setEditTaskCanvas({ 
                                    nodes: task.canvas_nodes || [], 
                                    edges: task.canvas_edges || [] 
                                  });
                                  setIsEditDialogOpen(true);
                                }}
                                disabled={isLoading}
                              >
                                <Edit className="h-4 w-4" />
                              </Button>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  setDeletingTask(task);
                                  setIsDeleteDialogOpen(true);
                                }}
                                disabled={isLoading}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
              )}
            </CardContent>
          </CollapsibleContent>
        </Collapsible>
      </Card>
            </>
          )}
        </TabsContent>

        <TabsContent value="users" className="space-y-6 mt-6">
          {isManagementLoading ? (
            <div className="flex items-center justify-center py-12">
              <div className="text-center">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
                <p className="text-muted-foreground">Загрузка данных пользователей...</p>
              </div>
            </div>
          ) : (
            <>
              {/* Users and Role Management Table */}
              <Card>
                <Collapsible open={isUsersTableOpen} onOpenChange={setIsUsersTableOpen}>
                  <CardHeader>
                    <CollapsibleTrigger asChild>
                      <div className="flex items-center justify-between w-full cursor-pointer hover:bg-muted/50 transition-colors rounded-md p-2 -m-2">
                        <div className="flex items-center gap-2">
                          <UserCog className="w-5 h-5" />
                          <CardTitle>Управление пользователями и ролями</CardTitle>
                        </div>
                        <ChevronDown className={cn(
                          "h-4 w-4 transition-transform duration-200",
                          isUsersTableOpen ? "rotate-180" : ""
                        )} />
                      </div>
                    </CollapsibleTrigger>
                    <CardDescription>
                      Список всех зарегистрированных пользователей с возможностью изменения ролей
                    </CardDescription>
                  </CardHeader>
                  <CollapsibleContent>
                    <CardContent>
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Имя пользователя</TableHead>
                            <TableHead>Полное имя</TableHead>
                            <TableHead>Email</TableHead>
                            <TableHead>Роль</TableHead>
                            <TableHead>Действия</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {users.map((user) => (
                            <TableRow key={user.id}>
                              <TableCell className="font-medium">{user.username}</TableCell>
                              <TableCell>{user.full_name}</TableCell>
                              <TableCell>{user.email}</TableCell>
                              <TableCell>
                                <Badge 
                                  variant={user.role === 'workspace_admin' || user.role === 'admin' ? 'default' : 'secondary'}
                                  className={user.role === 'workspace_admin' || user.role === 'admin' ? 'bg-purple-600 hover:bg-purple-700' : ''}
                                >
                                  {user.role === 'workspace_admin' || user.role === 'admin' ? (
                                    <>
                                      <Shield className="w-3 h-3 mr-1" />
                                      Администратор
                                    </>
                                  ) : (
                                    'Пользователь'
                                  )}
                                </Badge>
                              </TableCell>
                              <TableCell>
                                <div className="flex gap-2">
                                  {user.role === 'workspace_user' || user.role === 'user' ? (
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => handleRoleChange(user.id, 'workspace_admin')}
                                      className="text-purple-400 border-purple-400/50 hover:bg-purple-950/30 dark:hover:bg-purple-950/50"
                                    >
                                      <Shield className="w-3 h-3 mr-1" />
                                      Сделать админом
                                    </Button>
                                  ) : (
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() => handleRoleChange(user.id, 'workspace_user')}
                                      className="text-slate-400 border-slate-400/50 hover:bg-slate-950/30 dark:hover:bg-slate-950/50"
                                    >
                                      Убрать права админа
                                    </Button>
                                  )}
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => {
                                      setEditUsernameDialogUser(user);
                                      setNewUsername(user.username);
                                    }}
                                    className="text-cyan-400 border-cyan-400/50 hover:bg-cyan-950/30 dark:hover:bg-cyan-950/50"
                                  >
                                    <Edit className="w-3 h-3 mr-1" />
                                    Изменить ник
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => setPasswordDialogUser(user)}
                                    className="text-blue-400 border-blue-400/50 hover:bg-blue-950/30 dark:hover:bg-blue-950/50"
                                  >
                                    <Key className="w-3 h-3 mr-1" />
                                    Сменить пароль
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => setDeleteDialogUser(user)}
                                    className="text-red-400 border-red-400/50 hover:bg-red-950/30 dark:hover:bg-red-950/50"
                                  >
                                    <Trash2 className="w-3 h-3 mr-1" />
                                    Удалить
                                  </Button>
                                </div>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </CardContent>
                  </CollapsibleContent>
                </Collapsible>
              </Card>

              {/* Delete User Confirmation Dialog */}
              <Dialog open={!!deleteDialogUser} onOpenChange={() => setDeleteDialogUser(null)}>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Подтверждение удаления</DialogTitle>
                    <DialogDescription>
                      Вы действительно хотите удалить пользователя "{deleteDialogUser?.username}" ({deleteDialogUser?.full_name})?
                      <br />
                      <strong className="text-destructive">Это действие нельзя отменить!</strong>
                    </DialogDescription>
                  </DialogHeader>
                  <div className="flex justify-end gap-2 pt-4">
                    <Button 
                      variant="outline" 
                      onClick={() => setDeleteDialogUser(null)}
                      disabled={isLoading}
                    >
                      Отмена
                    </Button>
                    <Button 
                      variant="destructive" 
                      onClick={handleDeleteUser}
                      disabled={isLoading}
                    >
                      {isLoading ? 'Удаление...' : 'Удалить пользователя'}
                    </Button>
                  </div>
                </DialogContent>
              </Dialog>

              {/* Change Password Dialog */}
              <Dialog open={!!passwordDialogUser} onOpenChange={() => {
                setPasswordDialogUser(null);
                setNewPassword('');
              }}>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Изменить пароль</DialogTitle>
                    <DialogDescription>
                      Изменение пароля для пользователя "{passwordDialogUser?.username}" ({passwordDialogUser?.full_name})
                    </DialogDescription>
                  </DialogHeader>
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <Label htmlFor="newPassword">Новый пароль</Label>
                      <Input
                        id="newPassword"
                        type="password"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        placeholder="Введите новый пароль (минимум 6 символов)"
                        minLength={6}
                        required
                      />
                    </div>
                    <div className="flex justify-end gap-2">
                      <Button 
                        variant="outline" 
                        onClick={() => {
                          setPasswordDialogUser(null);
                          setNewPassword('');
                        }}
                        disabled={isLoading}
                      >
                        Отмена
                      </Button>
                      <Button 
                        onClick={handleChangePassword}
                        disabled={isLoading || newPassword.length < 6}
                      >
                        {isLoading ? 'Изменение...' : 'Изменить пароль'}
                      </Button>
                    </div>
                  </div>
                </DialogContent>
              </Dialog>

              {/* Edit Username Dialog */}
              <Dialog open={!!editUsernameDialogUser} onOpenChange={() => {
                setEditUsernameDialogUser(null);
                setNewUsername('');
              }}>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Изменить никнейм</DialogTitle>
                    <DialogDescription>
                      Изменение никнейма для пользователя "{editUsernameDialogUser?.full_name}"
                    </DialogDescription>
                  </DialogHeader>
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <Label htmlFor="newUsername">Новый никнейм</Label>
                      <Input
                        id="newUsername"
                        type="text"
                        value={newUsername}
                        onChange={(e) => setNewUsername(e.target.value)}
                        placeholder="Введите новый никнейм"
                        required
                      />
                      <p className="text-sm text-muted-foreground">
                        Текущий никнейм: {editUsernameDialogUser?.username}
                      </p>
                    </div>
                    <div className="flex justify-end gap-2">
                      <Button 
                        variant="outline" 
                        onClick={() => {
                          setEditUsernameDialogUser(null);
                          setNewUsername('');
                        }}
                        disabled={isLoading}
                      >
                        Отмена
                      </Button>
                      <Button 
                        onClick={handleChangeUsername}
                        disabled={isLoading || !newUsername.trim() || newUsername.trim() === editUsernameDialogUser?.username}
                      >
                        {isLoading ? 'Сохранение...' : 'Сохранить'}
                      </Button>
                    </div>
                  </div>
                </DialogContent>
              </Dialog>
            </>
          )}
        </TabsContent>

        <TabsContent value="verification" className="mt-6">
          {isVerificationLoading ? (
            <div className="flex items-center justify-center py-12">
              <div className="text-center">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
                <p className="text-muted-foreground">Загрузка данных проверки...</p>
              </div>
            </div>
          ) : (
            <VerificationReview />
          )}
        </TabsContent>

        <TabsContent value="kpi" className="mt-6">
          {isKpiLoading ? (
            <div className="flex items-center justify-center py-12">
              <div className="text-center">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
                <p className="text-muted-foreground">Загрузка KPI данных...</p>
              </div>
            </div>
          ) : (
            <iframe 
              src="/admin/kpi" 
              className="w-full h-[calc(100vh-200px)] border-0"
              title="KPI Dashboard"
            />
          )}
        </TabsContent>

        <TabsContent value="daily-summary" className="mt-6">
          <DailySummary />
        </TabsContent>


        <TabsContent value="ai-writer" className="mt-6">
          <AIWriterTab />
        </TabsContent>

        <TabsContent value="auto-time" className="mt-6">
          <AutoTimeTab />
        </TabsContent>

        <TabsContent value="models" className="mt-6">
          <ModelsTab />
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default AdminPanel;