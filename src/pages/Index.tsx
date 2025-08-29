import { useState, useEffect } from 'react';
import { Navigate } from 'react-router-dom';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { useUserRole } from '@/hooks/useUserRole';
import { useWorkspace } from '@/hooks/useWorkspace';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { format } from 'date-fns';
import TaskCard from '@/components/TaskCard';
import AdminPanel from '@/components/AdminPanel';
import { WorkspaceSelector } from '@/components/WorkspaceSelector';
import { LogOut, User, CheckCircle2, ChevronDown } from 'lucide-react';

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

const Index = () => {
  const { user, loading: authLoading, signOut } = useAuth();
  const { currentWorkspace, workspaces, loading: workspaceLoading, isWorkspaceAdmin } = useWorkspace();
  const { isAdmin, loading: roleLoading } = useUserRole(currentWorkspace?.id);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [profile, setProfile] = useState<any>(null);
  const [isCompletedTasksOpen, setIsCompletedTasksOpen] = useState(false);
  const [isWorkspaceLoading, setIsWorkspaceLoading] = useState(false);
  const { toast } = useToast();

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
    const workspaceId = currentWorkspace?.id;
    const workspaceName = currentWorkspace?.name;
    
    if (!user || !workspaceId) {
      console.log('❌ FETCH ABORTED: No user or workspace');
      console.log('❌ User:', !!user, 'Workspace ID:', workspaceId);
      setTasks([]);
      setIsWorkspaceLoading(false);
      return;
    }
    
    console.log('🎯 FETCH START:', workspaceName, 'ID:', workspaceId);
    console.log('👤 Current user ID:', user.id);
    console.log('🔍 Is admin?', isWorkspaceAdmin(workspaceId));
    
    // CRITICAL: Clear tasks immediately and force re-render
    setTasks([]);
    
    try {
      // Build query for specific workspace only
      let query = supabase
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
        .eq('workspace_id', workspaceId);

      // FIXED: Check admin status directly from database
      const { data: memberData } = await supabase
        .from('workspace_members')
        .select('role')
        .eq('workspace_id', workspaceId)
        .eq('user_id', user.id)
        .single();
      
      const isAdmin = memberData?.role === 'admin';
      console.log('🔒 DIRECT ADMIN CHECK:', memberData, 'Is admin?', isAdmin);

      // Admin sees all tasks, user sees only their tasks
      if (!isAdmin) {
        console.log('👤 USER MODE: Filtering to assigned tasks only');
        query = query.eq('assigned_to', user.id);
      } else {
        console.log('👑 ADMIN MODE: Fetching ALL workspace tasks');
      }

      console.log('📡 EXECUTING DB QUERY for workspace:', workspaceId);
      const { data, error } = await query
        .order('priority', { ascending: false })
        .order('created_at', { ascending: false });

      if (error) {
        console.error('💥 DB ERROR:', error);
        throw error;
      }

      console.log('📊 RAW RESULTS:', data?.length || 0, 'tasks for', workspaceName);
      console.log('👤 Current user ID:', user.id);
      console.log('🔍 Is admin?', isWorkspaceAdmin(workspaceId));
      console.log('📝 DETAILED RESULTS:', data?.map(t => ({ 
        title: t.title.substring(0, 50), 
        assigned_to: t.assigned_to,
        workspace: t.workspace_id,
        current_user: user.id,
        matches_workspace: t.workspace_id === workspaceId,
        assigned_to_current_user: t.assigned_to === user.id
      })));
      
      // CRITICAL: Verify we're still on the same workspace
      if (currentWorkspace?.id !== workspaceId) {
        console.log('🚫 WORKSPACE CHANGED DURING FETCH - ABORTING');
        setIsWorkspaceLoading(false);
        return;
      }

      // Process tasks with profiles
      const processedTasks = await Promise.all(
        (data || []).map(async (task) => {
          // Double-check workspace ID
          if (task.workspace_id !== workspaceId) {
            console.warn('⚠️ WRONG WORKSPACE TASK DETECTED:', task.id, task.workspace_id, 'vs', workspaceId);
            return null;
          }

          if (task.assigned_to) {
            try {
              const { data: profile } = await supabase
                .from('profiles')
                .select('username, full_name')
                .eq('user_id', task.assigned_to)
                .maybeSingle();
              return { ...task, profiles: profile };
            } catch (err) {
              console.warn('Profile fetch failed:', err);
              return { ...task, profiles: { username: 'Unknown', full_name: 'Unknown User' } };
            }
          }
          return task;
        })
      );

      // Filter out null values and ensure workspace consistency
      const validTasks = processedTasks.filter(task => 
        task && task.workspace_id === workspaceId
      ) as Task[];

      // FINAL CHECK: Only set if still on same workspace
      if (currentWorkspace?.id === workspaceId) {
        console.log('✅ FINAL: Setting', validTasks.length, 'tasks for', workspaceName);
        console.log('📋 TASK TITLES:', validTasks.map(t => t.title.substring(0, 30)));
        setTasks(validTasks);
        setIsWorkspaceLoading(false);
      } else {
        console.log('🚫 FINAL CHECK FAILED - workspace changed');
        setIsWorkspaceLoading(false);
      }

    } catch (error) {
      console.error('💥 FETCH ERROR:', error);
      setTasks([]); // Ensure cleared on error
      setIsWorkspaceLoading(false);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось загрузить задачи"
      });
    }
  };

  const getActiveTasks = () => {
    return tasks.filter(task => task.status !== 'completed');
  };

  const getCompletedTasks = () => {
    return tasks.filter(task => task.status === 'completed')
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  };

  useEffect(() => {
    console.log('🔄 WORKSPACE CHANGE DETECTED:', {
      workspace: currentWorkspace?.name,
      id: currentWorkspace?.id,
      user: !!user,
      timestamp: new Date().toISOString()
    });
    
    // IMMEDIATELY clear tasks and show loading
    console.log('🧹 CLEARING TASKS IMMEDIATELY for:', currentWorkspace?.name || 'no workspace');
    setTasks([]);
    setIsWorkspaceLoading(true);
    
    if (user && currentWorkspace && currentWorkspace.id) {
      console.log('🚀 STARTING FETCH for:', currentWorkspace.name, 'ID:', currentWorkspace.id);
      // Immediate fetch - no timeout
      fetchUserTasks();
      fetchUserProfile();
    } else {
      console.log('❌ Missing requirements:', {
        user: !!user,
        workspace: !!currentWorkspace,
        workspaceId: currentWorkspace?.id
      });
      setIsWorkspaceLoading(false);
    }
  }, [currentWorkspace?.id, currentWorkspace?.name, user?.id]); // Watch both ID and name

  const handleStatusChange = async (taskId: string, newStatus: 'pending' | 'in_progress' | 'completed') => {
    try {
      const updateData: any = { status: newStatus };

      const { error } = await supabase
        .from('tasks')
        .update(updateData)
        .eq('id', taskId);

      if (error) throw error;

      // Update local state
      setTasks(tasks.map(task => 
        task.id === taskId ? { ...task, status: newStatus } : task
      ));

      toast({
        title: "Статус обновлен",
        description: `Задача переведена в статус: ${
          newStatus === 'completed' ? 'Выполнено' : 
          newStatus === 'in_progress' ? 'В работе' : 'Ожидает'
        }`
      });
    } catch (error) {
      console.error('Error updating task status:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось обновить статус задачи"
      });
    }
  };

  // Authentication redirect check
  if (!authLoading && !user) {
    return <Navigate to="/auth" replace />;
  }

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

  // Admin/workspace admin users see the admin panel
  if (isWorkspaceAdmin()) {
    return (
      <div className="min-h-screen bg-background">
        <header className="border-b bg-card">
          <div className="container mx-auto px-4 py-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-4">
                <div className="flex items-center gap-2">
                  <User className="w-6 h-6" />
                  <span className="font-semibold">Менеджер задач</span>
                </div>
                <WorkspaceSelector />
                <Button 
                  onClick={() => {
                    console.log('🔄 MANUAL REFRESH clicked for:', currentWorkspace?.name, currentWorkspace?.id);
                    if (currentWorkspace && user) {
                      console.log('🚀 FORCING TASK FETCH NOW');
                      fetchUserTasks();
                    }
                  }}
                  variant="outline"
                  size="sm"
                >
                  🔄 Refresh
                </Button>
                <Button 
                  onClick={async () => {
                    console.log('🧪 DIRECT TEST: Forcing Nick workspace tasks');
                    const directWorkspaceId = '8127c6f6-e37b-45e8-982c-5174cf07a1bd';
                    
                    try {
                      const { data, error } = await supabase
                        .from('tasks')
                        .select('id, title, assigned_to, workspace_id')
                        .eq('workspace_id', directWorkspaceId);
                      
                      console.log('🧪 DIRECT RESULT:', error || `${data?.length} tasks found`);
                      console.log('🧪 DIRECT TASKS:', data?.map(t => t.title.substring(0, 30)));
                      
                      if (data && data.length > 0) {
                        alert(`SUCCESS: Found ${data.length} tasks in Nick's workspace!`);
                      } else {
                        alert('No tasks found - there might be an RLS issue');
                      }
                    } catch (err) {
                      console.error('🧪 DIRECT ERROR:', err);
                      alert('Error: ' + err);
                    }
                  }}
                  variant="secondary" 
                  size="sm"
                >
                  🧪 Test Direct
                </Button>
              </div>
              <Button variant="outline" onClick={signOut}>
                <LogOut className="w-4 h-4 mr-2" />
                Выйти
              </Button>
            </div>
          </div>
        </header>
        <main className="container mx-auto px-4 py-8">
          <AdminPanel key={currentWorkspace?.id} />
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b bg-card">
        <div className="container mx-auto px-4 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-4">
              <div className="flex items-center gap-2">
                <User className="w-6 h-6" />
                <div>
                  <span className="font-semibold">Мои задачи</span>
                  {profile && (
                    <p className="text-sm text-muted-foreground">
                      Добро пожаловать, {profile.username || profile.full_name}!
                    </p>
                  )}
                </div>
              </div>
              <WorkspaceSelector />
              <Button 
                onClick={() => {
                  console.log('🔄 MANUAL REFRESH clicked for:', currentWorkspace?.name, currentWorkspace?.id);
                  if (currentWorkspace && user) {
                    console.log('🚀 FORCING TASK FETCH NOW');
                    fetchUserTasks();
                  }
                }}
                variant="outline"
                size="sm"
              >
                Обновить
              </Button>
            </div>
            <Button variant="outline" onClick={signOut}>
              <LogOut className="w-4 h-4 mr-2" />
              Выйти
            </Button>
          </div>
        </div>
      </header>
      
      <main className="container mx-auto px-4 py-8">
        {!currentWorkspace ? (
          <div className="text-center py-12">
            <p className="text-lg text-muted-foreground mb-4">
              Выберите рабочее пространство для просмотра задач
            </p>
          </div>
        ) : (
          <div key={currentWorkspace.id} className="space-y-6">
            <div>
              <h1 className="font-bold text-4xl text-foreground">
                Задачи в {currentWorkspace.name}
                {isWorkspaceLoading && (
                  <span className="ml-3 text-lg text-muted-foreground animate-pulse">
                    загрузка...
                  </span>
                )}
              </h1>
              <p className="text-muted-foreground">
                Управляйте своими назначенными задачами
              </p>
            </div>

            {getActiveTasks().length === 0 ? (
              <Card>
                <CardContent className="flex flex-col items-center justify-center py-12">
                  <div className="text-center">
                    <h3 className="text-lg font-semibold mb-2">Активных задач пока нет</h3>
                    <p className="text-muted-foreground">
                      Активные задачи появятся здесь, когда администратор назначит их вам
                    </p>
                  </div>
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-4">
                {getActiveTasks().map(task => (
                  <TaskCard 
                    key={task.id} 
                    task={task} 
                    onStatusChange={handleStatusChange} 
                  />
                ))}
              </div>
            )}

            {/* Completed Tasks Section */}
            {getCompletedTasks().length > 0 && (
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
                            Просмотр завершенных задач ({getCompletedTasks().length})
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
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Задача</TableHead>
                            <TableHead>Приоритет</TableHead>
                            <TableHead>Дата создания</TableHead>
                            <TableHead>Дедлайн</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {getCompletedTasks().map((task) => (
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
                    </CardContent>
                  </CollapsibleContent>
                </Collapsible>
              </Card>
            )}
          </div>
        )}
      </main>
    </div>
  );
};

export default Index;