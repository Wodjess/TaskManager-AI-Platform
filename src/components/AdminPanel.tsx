import { useState, useEffect } from 'react';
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
import { useWorkspace } from '@/hooks/useWorkspace';
import { Plus, Users, CheckCircle2, Clock, Play, UserCog, Shield, Edit, CalendarIcon, Filter, ArrowUpDown, ChevronDown, Trash2, Key, Building2 } from 'lucide-react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import TaskCard from './TaskCard';
import { WorkspaceManagement } from './WorkspaceManagement';

interface User {
  id: string;
  username: string;
  full_name: string;
  email: string;
  role: 'admin' | 'user';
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
  workspace_id?: string;
  profiles?: {
    username: string;
    full_name: string;
  };
}

const AdminPanel = () => {
  const { currentWorkspace, isWorkspaceAdmin } = useWorkspace();
  const [users, setUsers] = useState<User[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [isCreateDialogOpen, setIsCreateDialogOpen] = useState(false);
  const [isEditDialogOpen, setIsEditDialogOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [filterUser, setFilterUser] = useState<string>('all');
  const [sortBy, setSortBy] = useState<'priority' | 'created_at' | 'deadline' | 'assignee'>('priority');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
  const [isUsersTableOpen, setIsUsersTableOpen] = useState(true);
  const [isCompletedTasksOpen, setIsCompletedTasksOpen] = useState(false);
  const [deleteDialogUser, setDeleteDialogUser] = useState<User | null>(null);
  const [passwordDialogUser, setPasswordDialogUser] = useState<User | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const { toast } = useToast();

  useEffect(() => {
    console.log('🔥 ADMIN PANEL - useEffect triggered:', {
      currentWorkspace: currentWorkspace?.name,
      workspaceId: currentWorkspace?.id,
      isAdmin: currentWorkspace ? isWorkspaceAdmin(currentWorkspace.id) : false,
      timestamp: new Date().toISOString()
    });
    
    // Clear data immediately when workspace changes
    console.log('🧹 ADMIN - Clearing users and tasks');
    setUsers([]);
    setTasks([]);
    
    if (currentWorkspace && isWorkspaceAdmin(currentWorkspace.id)) {
      console.log('✅ ADMIN - Fetching data for workspace:', currentWorkspace.name);
      setTimeout(() => {
        console.log('🚀 ADMIN - DELAYED FETCH START');
        fetchUsers();
        fetchTasks();
      }, 100);
    } else {
      console.log('❌ ADMIN - No access or no workspace:', {
        workspace: !!currentWorkspace,
        isAdmin: currentWorkspace ? isWorkspaceAdmin(currentWorkspace.id) : false
      });
    }
  }, [currentWorkspace?.id, currentWorkspace?.name]); // Watch both ID and name

  const fetchUsers = async () => {
    if (!currentWorkspace) {
      console.log('❌ ADMIN - Cannot fetch users, no workspace');
      return;
    }

    console.log('👥 ADMIN - Fetching users for workspace:', currentWorkspace.name, 'ID:', currentWorkspace.id);

    try {
      // First get workspace members
      console.log('📡 ADMIN - Querying workspace_members...');
      const { data: members, error: membersError } = await supabase
        .from('workspace_members')
        .select('user_id, role')
        .eq('workspace_id', currentWorkspace.id);

      if (membersError) {
        console.error('💥 ADMIN - Members query error:', membersError);
        throw membersError;
      }

      console.log('📊 ADMIN - Found members:', members?.length || 0, members);

      if (!members || members.length === 0) {
        console.log('⚠️ ADMIN - No members found in workspace');
        setUsers([]);
        return;
      }

      // Get profiles for workspace members
      const userIds = members.map(m => m.user_id);
      console.log('👤 ADMIN - Fetching profiles for user IDs:', userIds);
      
      const { data: profiles, error: profilesError } = await supabase
        .from('profiles')
        .select('user_id, username, full_name')
        .in('user_id', userIds);

      if (profilesError) {
        console.error('💥 ADMIN - Profiles query error:', profilesError);
        throw profilesError;
      }

      console.log('📊 ADMIN - Found profiles:', profiles?.length || 0, profiles);

      // Combine data
      const usersData = profiles?.map((profile) => {
        const member = members.find(m => m.user_id === profile.user_id);
        return {
          id: profile.user_id,
          username: profile.username || 'Unknown',
          full_name: profile.full_name || 'Unknown',
          email: 'Hidden', // Email hidden for privacy
          role: (member?.role || 'user') as 'admin' | 'user',
        };
      }) || [];

      console.log('✅ ADMIN - Final users data:', usersData);
      setUsers(usersData);
    } catch (error) {
      console.error('💥 ADMIN - Error fetching users:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось загрузить пользователей",
      });
      setUsers([]);
    }
  };

  const handleRoleChange = async (userId: string, newRole: 'admin' | 'user') => {
    if (!currentWorkspace) return;

    try {
      const { error } = await supabase
        .from('workspace_members')
        .update({ role: newRole })
        .eq('workspace_id', currentWorkspace.id)
        .eq('user_id', userId);

      if (error) throw error;

      toast({
        title: "Роль изменена",
        description: `Роль пользователя успешно изменена на ${newRole === 'admin' ? 'администратора' : 'пользователя'}`,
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

  const fetchTasks = async () => {
    if (!currentWorkspace) {
      setTasks([]);
      return;
    }

    // Store current workspace ID to prevent race conditions
    const currentWorkspaceId = currentWorkspace.id;
    console.log('🔧 Admin fetching tasks for workspace:', currentWorkspace.name, 'ID:', currentWorkspaceId);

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
          assigned_to,
          workspace_id
        `)
        .eq('workspace_id', currentWorkspaceId)
        .order('priority', { ascending: false })
        .order('created_at', { ascending: false });

      if (error) throw error;

      // Double-check we're still on the same workspace before processing
      if (currentWorkspace?.id !== currentWorkspaceId) {
        console.log('🚫 Admin: Workspace changed during fetch, ignoring results');
        return;
      }

      // Get profiles for assigned users - handle failures gracefully  
      const tasksWithProfiles = await Promise.all(
        (data || []).map(async (task) => {
          // Extra safety check - ensure task belongs to current workspace
          if (task.workspace_id !== currentWorkspaceId) {
            console.warn('⚠️ Admin: Task from wrong workspace filtered out:', task.id);
            return null;
          }
          
          if (task.assigned_to) {
            try {
              const { data: profile } = await supabase
                .from('profiles')
                .select('username, full_name')
                .eq('user_id', task.assigned_to)
                .single();
              
              return {
                ...task,
                profiles: profile,
              };
            } catch (profileError) {
              console.warn('Failed to fetch profile for user:', task.assigned_to, profileError);
              // Return task without profile info if profile fetch fails
              return {
                ...task,
                profiles: { username: 'Unknown', full_name: 'Unknown User' },
              };
            }
          }
          return task;
        })
      );

      // Filter out any null values and ensure all tasks belong to current workspace
      const validTasks = tasksWithProfiles.filter(task => 
        task && task.workspace_id === currentWorkspaceId
      ) as Task[];

      // Final check before setting state
      if (currentWorkspace?.id === currentWorkspaceId) {
        setTasks(validTasks);
        console.log('✅ Admin tasks loaded for workspace:', currentWorkspace.name, 'Count:', validTasks.length);
      }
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
    if (!currentWorkspace) return;
    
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
        });

      if (error) throw error;

      toast({
        title: "Задача создана",
        description: "Новая задача успешно добавлена",
      });

      setIsCreateDialogOpen(false);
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

    try {
      const { error } = await supabase
        .from('tasks')
        .update({
          title,
          description: description || null,
          priority,
          deadline,
          assigned_to: assignedTo || null,
        })
        .eq('id', editingTask.id);

      if (error) throw error;

      toast({
        title: "Задача обновлена",
        description: "Задача успешно изменена",
      });

      setIsEditDialogOpen(false);
      setEditingTask(null);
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
    return tasks.filter(task => task.status === 'completed')
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  };

  const completedTasks = getCompletedTasks();

  return (
    <div key={currentWorkspace?.id} className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold">Административная панель</h1>
          <p className="text-muted-foreground">
            Управление задачами и пользователями в {currentWorkspace?.name}
          </p>
        </div>
        <Dialog open={isCreateDialogOpen} onOpenChange={setIsCreateDialogOpen}>
          <DialogTrigger asChild>
            <Button variant="secondary" className="bg-muted text-muted-foreground hover:bg-muted/80">
              <Plus className="w-4 h-4 mr-2" />
              Создать задачу
            </Button>
          </DialogTrigger>
          <DialogContent>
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

        {/* Edit Task Dialog */}
        <Dialog open={isEditDialogOpen} onOpenChange={setIsEditDialogOpen}>
          <DialogContent>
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
      </div>

      <Tabs defaultValue="tasks" className="space-y-6">
        <TabsList>
          <TabsTrigger value="tasks">Задачи</TabsTrigger>
        </TabsList>

        <TabsContent value="tasks" className="space-y-6">
          {/* Statistics Cards */}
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
                          variant={user.role === 'admin' ? 'default' : 'secondary'}
                          className={user.role === 'admin' ? 'bg-purple-600 hover:bg-purple-700' : ''}
                        >
                          {user.role === 'admin' ? (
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
                           {user.role === 'user' ? (
                             <Button
                               size="sm"
                               variant="outline"
                               onClick={() => handleRoleChange(user.id, 'admin')}
                               className="text-purple-400 border-purple-400/50 hover:bg-purple-950/30 dark:hover:bg-purple-950/50"
                             >
                               <Shield className="w-3 h-3 mr-1" />
                               Сделать админом
                             </Button>
                           ) : (
                             <Button
                               size="sm"
                               variant="outline"
                               onClick={() => handleRoleChange(user.id, 'user')}
                               className="text-slate-400 border-slate-400/50 hover:bg-slate-950/30 dark:hover:bg-slate-950/50"
                             >
                               Убрать права админа
                             </Button>
                           )}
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

      {/* Tasks List */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle>Все задачи</CardTitle>
              <CardDescription>
                Список всех созданных задач с их статусами
              </CardDescription>
            </div>
            <div className="flex items-center gap-4">
              {/* Filters and Sorting */}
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
                  onClick={() => setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc')}
                >
                  {sortOrder === 'asc' ? '↑' : '↓'}
                </Button>
              </div>
            </div>
          </div>
        </CardHeader>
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
                  onEditTask={(task) => {
                    setEditingTask(task);
                    setIsEditDialogOpen(true);
                  }}
                />
              ))
            )}
          </div>
        </CardContent>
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
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </CollapsibleContent>
        </Collapsible>
      </Card>
        </TabsContent>

      </Tabs>
    </div>
  );
};

export default AdminPanel;