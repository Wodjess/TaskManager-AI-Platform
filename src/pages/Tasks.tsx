import { useState, useEffect } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { useAuth } from '@/hooks/useAuth';
import { useUserRole } from '@/hooks/useUserRole';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { format } from 'date-fns';
import TaskCard from '@/components/TaskCard';
import { CheckCircle2, ChevronDown, Eye } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import TaskDescription from '@/components/TaskDescription';
import { api } from '@/integrations/api/client';
import { useWorkspace } from '@/hooks/useWorkspace';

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
  profiles?: {
    username: string;
    full_name: string;
  };
  last_ai_verification_at?: string | null;
  last_ai_verification_by?: string | null;
  verification_history?: any[];
  ai_verification_context?: string | null;
}

const Tasks = () => {
  const { user } = useAuth();
  const { isAdmin } = useUserRole(user);
  const { currentWorkspaceId } = useWorkspace();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [isCompletedTasksOpen, setIsCompletedTasksOpen] = useState(false);
  const [userProfile, setUserProfile] = useState<{ username: string } | null>(null);
  const { toast } = useToast();

  useEffect(() => {
    if (user) {
      fetchUserProfile();
      fetchUserTasks();
    }
  }, [user, currentWorkspaceId]);

  const fetchUserProfile = async () => {
    if (!user) return;
    
    try {
      const profile = await api.get<{ username: string }>('/profiles/me');
      setUserProfile(profile);
    } catch (error) {
      console.error('Error fetching user profile:', error);
    }
  };

  const fetchUserTasks = async () => {
    if (!user || !currentWorkspaceId) return;
    
    try {
      const response = await api.post<{ items: Task[] }>('/tasks/list', {
        workspace_uuid: currentWorkspaceId,
        filters: {
          assigned_to: user.id,
        },
        sort: {
          field: 'priority',
          direction: 'desc',
        },
      });

      const sorted = [...response.items].sort((a, b) => {
        if (a.priority === b.priority) {
          return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
        }
        return b.priority - a.priority;
      });

      setTasks(sorted);
    } catch (error) {
      console.error('Error fetching user tasks:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось загрузить задачи",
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

  const handleStatusChange = async (taskId: string, newStatus: 'pending' | 'in_progress' | 'completed') => {
    if (!currentWorkspaceId) return;
    try {
      const updateData: any = {
        status: newStatus
      };

      // Set completed_at when task is marked as completed, clear it otherwise
      if (newStatus === 'completed') {
        updateData.completed_at = new Date().toISOString();
      } else {
        updateData.completed_at = null;
      }

      await api.post('/tasks/update', {
        workspace_uuid: currentWorkspaceId,
        task_id: taskId,
        patch: updateData,
      });

      // Reload all tasks to get fresh verification_history and other fields
      await fetchUserTasks();

      toast({
        title: "Статус обновлен",
        description: `Задача переведена в статус: ${
          newStatus === 'completed' ? 'Выполнено' : 
          newStatus === 'in_progress' ? 'В работе' : 
          'Ожидает'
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

  const handleTaskUpdated = (updatedTask: Task) => {
    setTasks(prevTasks => 
      prevTasks.map(task => 
        task.id === updatedTask.id ? updatedTask : task
      )
    );
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-bold text-4xl text-slate-100">Мои задачи</h1>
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
              onTaskUpdated={handleTaskUpdated}
              currentUsername={userProfile?.username || 'user'}
              currentUserId={user?.id || ''}
              isAdmin={isAdmin}
            />
          ))}
        </div>
      )}

      {getCompletedTasks().length > 0 && (
        <Card>
          <Collapsible
            open={isCompletedTasksOpen}
            onOpenChange={setIsCompletedTasksOpen}
          >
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
                  <ChevronDown
                    className={cn(
                      "w-5 h-5 transition-transform duration-200",
                      isCompletedTasksOpen && "rotate-180"
                    )}
                  />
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
                      <TableHead>Действия</TableHead>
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
                                  : task.description}
                              </div>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              task.priority >= 8 ? 'destructive' :
                              task.priority >= 6 ? 'default' :
                              'secondary'
                            }
                          >
                            {task.priority}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          {format(new Date(task.created_at), 'dd.MM.yyyy HH:mm')}
                        </TableCell>
                        <TableCell>
                          {task.deadline ? (
                            <span
                              className={cn(
                                new Date(task.deadline) < new Date()
                                  ? 'text-destructive'
                                  : 'text-muted-foreground'
                              )}
                            >
                              {format(new Date(task.deadline), 'dd.MM.yyyy HH:mm')}
                            </span>
                          ) : (
                            <span className="text-muted-foreground">Не установлен</span>
                          )}
                        </TableCell>
                        <TableCell>
                          <Dialog>
                            <DialogTrigger asChild>
                              <Button variant="ghost" size="sm">
                                <Eye className="h-4 w-4 mr-2" />
                                Описание
                              </Button>
                            </DialogTrigger>
                            <DialogContent className="w-[90vw] h-[90vh] max-w-[90vw] max-h-[90vh] overflow-y-auto">
                              <DialogHeader>
                                <DialogTitle>{task.title}</DialogTitle>
                              </DialogHeader>
                              {task.description ? (
                                <TaskDescription description={task.description} />
                              ) : (
                                <p className="text-muted-foreground text-sm">Описание отсутствует</p>
                              )}
                            </DialogContent>
                          </Dialog>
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
  );
};

export default Tasks;
