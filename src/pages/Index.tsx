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
    console.log('🚀 fetchUserTasks called with:', {
      user: !!user,
      currentWorkspace: currentWorkspace?.name,
      workspaceId: currentWorkspace?.id
    });

    if (!user || !currentWorkspace) {
      console.log('❌ Cannot fetch tasks - missing user or workspace');
      setTasks([]);
      return;
    }
    
    console.log('📋 Fetching tasks for workspace:', currentWorkspace.name, 'ID:', currentWorkspace.id);
    console.log('👤 Is workspace admin:', isWorkspaceAdmin(currentWorkspace.id));
    console.log('🏢 Available workspaces:', workspaces.map(w => w.name));
    
    // Store current workspace ID to prevent race conditions
    const currentWorkspaceId = currentWorkspace.id;
    
    // Always clear tasks first to prevent showing stale data
    console.log('🧹 Clearing tasks immediately');
    setTasks([]);

    // Check if user has access to this workspace
    const userWorkspace = workspaces.find(w => w.id === currentWorkspaceId);
    console.log('🔍 User workspace access check:', {
      targetWorkspaceId: currentWorkspaceId,
      targetWorkspaceName: currentWorkspace.name,
      hasAccess: !!userWorkspace,
      userRole: userWorkspace?.user_role
    });
    
    if (!userWorkspace) {
      console.log('❌ User does not have access to workspace:', currentWorkspace.name);
      toast({
        variant: "destructive",
        title: "Нет доступа",
        description: `У вас нет доступа к рабочему пространству "${currentWorkspace.name}"`
      });
      return;
    }

    try {
      console.log('🎯 Building database query for workspace:', currentWorkspaceId);
      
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
        .eq('workspace_id', currentWorkspaceId);

      // If user is not an admin, only show tasks assigned to them
      const isAdmin = isWorkspaceAdmin(currentWorkspaceId);
      console.log('👑 Admin status for query:', isAdmin);
      
      if (!isAdmin) {
        query = query.eq('assigned_to', user.id);
        console.log('👤 Non-admin: filtering tasks to user ID:', user.id);
      }

      console.log('📡 Executing database query...');
      const { data, error } = await query
        .order('priority', { ascending: false })
        .order('created_at', { ascending: false });

      if (error) {
        console.error('💥 Database query error:', error);
        throw error;
      }

      console.log('📊 Raw tasks from database:', {
        count: data?.length || 0,
        workspaceId: currentWorkspaceId,
        tasks: data?.map(t => ({ id: t.id, title: t.title, workspace_id: t.workspace_id }))
      });

      // Double-check we're still on the same workspace before setting tasks
      if (currentWorkspace?.id !== currentWorkspaceId) {
        console.log('🚫 Workspace changed during fetch, ignoring results');
        console.log('🚫 Expected:', currentWorkspaceId, 'Current:', currentWorkspace?.id);
        return;
      }

      // Get profiles for assigned users - handle failures gracefully
      const tasksWithProfiles = await Promise.all((data || []).map(async (task) => {
        // Extra safety check - ensure task belongs to current workspace
        if (task.workspace_id !== currentWorkspaceId) {
          console.warn('⚠️ Task from wrong workspace filtered out:', {
            taskId: task.id,
            taskWorkspace: task.workspace_id,
            expectedWorkspace: currentWorkspaceId,
            taskTitle: task.title
          });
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
          } catch (profileError) {
            console.warn('Failed to fetch profile for user:', task.assigned_to, profileError);
            // Return task without profile info if profile fetch fails
            return { ...task, profiles: { username: 'Unknown', full_name: 'Unknown User' } };
          }
        }
        return task;
      }));

      // Filter out any null values and ensure all tasks belong to current workspace
      const validTasks = tasksWithProfiles.filter(task => 
        task && task.workspace_id === currentWorkspaceId
      ) as Task[];

      console.log('✅ Processed tasks:', {
        originalCount: data?.length || 0,
        filteredCount: validTasks.length,
        validTasks: validTasks.map(t => ({ id: t.id, title: t.title, workspace_id: t.workspace_id }))
      });

      // Final check before setting state
      if (currentWorkspace?.id === currentWorkspaceId) {
        setTasks(validTasks);
        console.log('✅ Tasks set in state for workspace:', currentWorkspace.name, 'Count:', validTasks.length);
        
        if (validTasks.length === 0) {
          console.log('ℹ️ No tasks found in workspace:', currentWorkspace.name);
        }
      } else {
        console.log('🚫 Final check failed - workspace changed during processing');
        console.log('Expected:', currentWorkspaceId, 'Current:', currentWorkspace?.id);
      }
    } catch (error) {
      console.error('💥 Error fetching tasks:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось загрузить задачи"
      });
      // Ensure tasks are cleared on error
      setTasks([]);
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
    console.log('🔥 CRITICAL DEBUG - Index useEffect triggered:', {
      user: !!user,
      userId: user?.id,
      currentWorkspace: currentWorkspace?.name,
      workspaceId: currentWorkspace?.id,
      timestamp: new Date().toISOString(),
      effectTrigger: Math.random() // This will help us see if effect actually runs
    });
    
    // Force immediate task clearing
    console.log('🧹 FORCE CLEARING TASKS');
    setTasks([]);
    
    if (user && currentWorkspace) {
      console.log('✅ Conditions met, fetching tasks for:', currentWorkspace.name);
      // Add small delay to ensure state is cleared first
      setTimeout(() => {
        console.log('🚀 DELAYED FETCH START for:', currentWorkspace.name);
        fetchUserTasks();
        fetchUserProfile();
      }, 50);
    } else {
      console.log('❌ Conditions not met:', {user: !!user, workspace: !!currentWorkspace});
    }
  }, [user?.id, currentWorkspace?.id, currentWorkspace?.name]); // Watch ID and name separately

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