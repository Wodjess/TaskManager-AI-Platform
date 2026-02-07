import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Calendar, User, CheckCircle2, Clock, Play, AlertTriangle, CalendarDays, Edit, Trash2, Paperclip, Download, FileText, File } from 'lucide-react';
import TaskDescription from './TaskDescription';
import TaskCanvas from './TaskCanvas';
import { useState, useEffect, useRef } from 'react';
import TaskSubmissionWizard from './TaskSubmissionWizard';
import { TaskVerificationChat } from './TaskVerificationChat';
import { api, parseAccessToken, getAccessToken } from '@/integrations/api/client';
import { useToast } from '@/hooks/use-toast';
import type { CriteriaItem } from '@/types/criteria';

interface TaskAttachment {
  filename: string;
  path: string;
  size: number;
  uploaded_at: string;
  commit_sha: string;
  repo: string;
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
  profiles?: {
    username: string;
    full_name: string;
  };
  last_ai_verification_at?: string | null;
  last_ai_verification_by?: string | null;
  verification_history?: any[];
  ai_verification_context?: string | null;
  file_finder_criteria?: CriteriaItem[];
  attachments?: TaskAttachment[];
}

interface TaskCardProps {
  task: Task;
  onStatusChange?: (taskId: string, newStatus: 'pending' | 'in_progress' | 'completed') => void;
  onEditTask?: (task: Task) => void;
  onDeleteTask?: (task: Task) => void;
  onTaskUpdated?: (updatedTask: Task) => void;
  showAssignee?: boolean;
  isAdmin?: boolean;
  currentUsername?: string;
  currentUserId?: string;
}

const getFileIcon = (filename: string) => {
  const ext = filename.split('.').pop()?.toLowerCase();
  if (['pdf'].includes(ext || '')) return <FileText className="w-4 h-4 text-red-400" />;
  if (['doc', 'docx'].includes(ext || '')) return <FileText className="w-4 h-4 text-blue-400" />;
  if (['xls', 'xlsx'].includes(ext || '')) return <FileText className="w-4 h-4 text-green-400" />;
  if (['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext || '')) return <FileText className="w-4 h-4 text-purple-400" />;
  return <File className="w-4 h-4 text-muted-foreground" />;
};

const formatFileSize = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const TaskCard = ({ task, onStatusChange, onEditTask, onDeleteTask, onTaskUpdated, showAssignee = false, isAdmin = false, currentUsername = 'user', currentUserId = '' }: TaskCardProps) => {
  const [commitSelectorOpen, setCommitSelectorOpen] = useState(false);
  const [isCheckingActiveJob, setIsCheckingActiveJob] = useState(false);
  const [activeJobData, setActiveJobData] = useState<{
    jobId: string;
    status: string;
    toolLog?: any[];
  } | null>(null);
  const [shouldRefreshTaskOnClose, setShouldRefreshTaskOnClose] = useState(false);
  const [downloadingFile, setDownloadingFile] = useState<string | null>(null);
  const refreshTimerRef = useRef<NodeJS.Timeout | null>(null);
  const { toast } = useToast();

  // Cleanup timer on unmount
  useEffect(() => {
    return () => {
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
      }
    };
  }, []);

  // Reusable function to refresh task data
  const refreshTaskData = async () => {
    const workspaceId = parseAccessToken()?.workspace_id;
    if (!workspaceId) return;

    try {
      const updatedTask = await api.post<Task>('/tasks/get', {
        workspace_uuid: workspaceId,
        task_id: task.id,
      });

      if (updatedTask) {
        if (onTaskUpdated) {
          onTaskUpdated(updatedTask);
        } else if (onStatusChange) {
          const newStatus = updatedTask.status as 'pending' | 'in_progress' | 'completed';
          onStatusChange(task.id, newStatus);
        }
      }
    } catch (error) {
      console.error('Failed to refresh task:', error);
    }
  };

  const handleDownloadAttachment = async (filename: string) => {
    const workspaceId = parseAccessToken()?.workspace_id;
    if (!workspaceId) {
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось определить рабочее пространство",
      });
      return;
    }

    setDownloadingFile(filename);
    try {
      const RAW_API_URL = import.meta.env.VITE_API_URL || 'https://dev.swifttask.ru/api/v1';
      const API_URL = RAW_API_URL.replace(/^['"]+|['"]+$/g, '');
      
      const response = await fetch(`${API_URL}/tasks/download-attachment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${getAccessToken()}`,
        },
        body: JSON.stringify({
          workspace_uuid: workspaceId,
          task_id: task.id,
          filename: filename,
        }),
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.detail || 'Failed to download file');
      }

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (error: any) {
      console.error('Failed to download attachment:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: error?.message || "Не удалось скачать файл",
      });
    } finally {
      setDownloadingFile(null);
    }
  };
  
  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'completed':
        return <CheckCircle2 className="w-4 h-4" />;
      case 'in_progress':
        return <Play className="w-4 h-4" />;
      default:
        return <Clock className="w-4 h-4" />;
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'completed':
        return 'bg-emerald-500/10 text-emerald-400 border-emerald-600/30 dark:text-emerald-300 dark:border-emerald-600/40';
      case 'in_progress':
        return 'bg-blue-500/10 text-blue-400 border-blue-600/30 dark:text-blue-300 dark:border-blue-600/40';
      default:
        return 'bg-slate-500/10 text-slate-400 border-slate-600/30 dark:text-slate-300 dark:border-slate-600/40';
    }
  };

  const getStatusText = (status: string) => {
    switch (status) {
      case 'completed':
        return 'Выполнено';
      case 'in_progress':
        return 'В работе';
      default:
        return 'Ожидает';
    }
  };

  const getPriorityColor = (priority: number) => {
    if (priority >= 8) return 'text-purple-400 dark:text-purple-300';
    if (priority >= 6) return 'text-blue-400 dark:text-blue-300';
    if (priority >= 4) return 'text-cyan-400 dark:text-cyan-300';
    return 'text-muted-foreground';
  };

  const getPriorityText = (priority: number) => {
    if (priority >= 8) return 'Высокий';
    if (priority >= 6) return 'Средний';
    if (priority >= 4) return 'Низкий';
    return 'Очень низкий';
  };

  const isOverdue = (deadline?: string) => {
    if (!deadline) return false;
    return new Date(deadline) < new Date();
  };

  const getDeadlineColor = (deadline: string | undefined, status: string) => {
    if (status === 'completed') return 'text-muted-foreground';
    if (!deadline) return 'text-muted-foreground';
    if (isOverdue(deadline)) return 'text-purple-400 dark:text-purple-300';
    
    const deadlineDate = new Date(deadline);
    const now = new Date();
    const diffDays = Math.ceil((deadlineDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
    
    if (diffDays <= 1) return 'text-blue-400 dark:text-blue-300';
    if (diffDays <= 3) return 'text-cyan-400 dark:text-cyan-300';
    return 'text-muted-foreground';
  };

  const canUpdateStatus = !isAdmin && task.status !== 'completed';
  const canInteractWithCheckboxes = task.assigned_to === currentUserId || isAdmin;

  const handleCompleteClick = async () => {
    setIsCheckingActiveJob(true);
    try {
      const data = await api.post<{
        hasActiveJob: boolean;
        jobId?: string;
        status?: string;
        toolLog?: any[];
      }>('/edge/check-active-file-finder', { taskId: task.id });
      
      if (data.hasActiveJob && data.jobId) {
        setActiveJobData({
          jobId: data.jobId,
          status: data.status || 'processing',
          toolLog: data.toolLog,
        });
      } else {
        setActiveJobData(null);
      }
    } catch (error) {
      console.error('Error checking active job:', error);
      setActiveJobData(null);
    } finally {
      setIsCheckingActiveJob(false);
      setCommitSelectorOpen(true);
    }
  };

  const handleCheckboxChange = async (checkboxIndex: number, checked: boolean) => {
    const workspaceId = parseAccessToken()?.workspace_id;
    if (!workspaceId) {
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось определить рабочее пространство",
      });
      return;
    }

    try {
      const updatedTask = await api.post<Task>('/tasks/toggle-checkbox', {
        workspace_uuid: workspaceId,
        task_id: task.id,
        checkbox_index: checkboxIndex,
        checked: checked,
      });

      if (updatedTask && onTaskUpdated) {
        onTaskUpdated(updatedTask);
      }
    } catch (error) {
      console.error('Failed to toggle checkbox:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось обновить чекбокс",
      });
    }
  };

  const handleCommitVerificationSuccess = () => {
    // Don't update task list immediately - this would cause TaskCard to unmount
    // and close the dialog before user can read the result.
    // Instead, set a flag to refresh the task when dialog closes.
    setShouldRefreshTaskOnClose(true);

    // Start 5-minute fallback timer to update task even if dialog stays open
    if (refreshTimerRef.current) {
      clearTimeout(refreshTimerRef.current);
    }
    refreshTimerRef.current = setTimeout(() => {
      setShouldRefreshTaskOnClose(false);
      refreshTaskData();
    }, 5 * 60 * 1000); // 5 minutes
  };

  const handleDialogClose = async (open: boolean) => {
    setCommitSelectorOpen(open);

    if (!open) {
      // Dialog is closing - clean up active job data
      setActiveJobData(null);

      // Clear fallback timer since user closed dialog manually
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }

      // If verification succeeded, refresh task data now
      if (shouldRefreshTaskOnClose) {
        setShouldRefreshTaskOnClose(false);
        await refreshTaskData();
      }
    }
  };

  return (
    <>
      <TaskSubmissionWizard
        open={commitSelectorOpen}
        onOpenChange={handleDialogClose}
        taskId={task.id}
        taskTitle={task.title}
        taskDescription={task.description || ''}
        username={currentUsername}
        onSuccess={handleCommitVerificationSuccess}
        lastAiVerificationAt={task.last_ai_verification_at}
        lastAiVerificationBy={task.last_ai_verification_by}
        currentUserId={currentUserId}
        activeJobData={activeJobData}
      />
      <Card className="w-full">
      <CardHeader className="pb-3">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="flex-1 min-w-0">
            <CardTitle className="text-lg break-words">{task.title}</CardTitle>
            {task.description && (
              <div className="mt-3">
                <TaskDescription 
                  description={task.description}
                  isInteractive={canInteractWithCheckboxes}
                  onCheckboxChange={handleCheckboxChange}
                />
              </div>
            )}
            {(task.canvas_nodes && task.canvas_nodes.length > 0) && (
              <div className="mt-4">
                <h4 className="text-sm font-medium mb-2">Canvas</h4>
                <TaskCanvas
                  canvasNodes={task.canvas_nodes}
                  canvasEdges={task.canvas_edges || []}
                  isEditable={false}
                />
              </div>
            )}
            {/* Attachments Section */}
            {task.attachments && task.attachments.length > 0 && (
              <div className="mt-4">
                <h4 className="text-sm font-medium mb-2 flex items-center gap-1.5">
                  <Paperclip className="w-4 h-4" />
                  Прикрепленные файлы ({task.attachments.length})
                </h4>
                <div className="space-y-1.5">
                  {task.attachments.map((attachment, index) => (
                    <div 
                      key={`${attachment.filename}-${index}`}
                      className="flex items-center justify-between p-2 bg-muted/50 rounded-lg"
                    >
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        {getFileIcon(attachment.filename)}
                        <span className="text-sm truncate">{attachment.filename}</span>
                        <span className="text-xs text-muted-foreground shrink-0">
                          ({formatFileSize(attachment.size)})
                        </span>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 w-7 p-0 shrink-0"
                        onClick={() => handleDownloadAttachment(attachment.filename)}
                        disabled={downloadingFile === attachment.filename}
                        title="Скачать файл"
                      >
                        {downloadingFile === attachment.filename ? (
                          <div className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
                        ) : (
                          <Download className="w-4 h-4" />
                        )}
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          
          <div className="flex flex-col sm:flex-row items-start sm:items-center gap-2 shrink-0">
            <Badge 
              variant="outline" 
              className={`${getStatusColor(task.status)} whitespace-nowrap`}
            >
              <div className="flex items-center gap-1">
                {getStatusIcon(task.status)}
                {getStatusText(task.status)}
              </div>
            </Badge>
            
            {isAdmin && (
              <div className="flex gap-1">
                {task.status !== 'completed' && onStatusChange && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => onStatusChange(task.id, 'completed')}
                    className="shrink-0 text-emerald-400 hover:text-emerald-300"
                    title="Завершить задачу"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                  </Button>
                )}
                {onEditTask && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => onEditTask(task)}
                    className="shrink-0"
                  >
                    <Edit className="w-4 h-4" />
                  </Button>
                )}
                {onDeleteTask && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => onDeleteTask(task)}
                    className="text-destructive hover:text-destructive shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="pt-0">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
            <div className="flex items-center gap-1 whitespace-nowrap">
              <Calendar className="w-4 h-4 shrink-0" />
              <span>{new Date(task.created_at).toLocaleDateString('ru-RU')}</span>
            </div>
            <div className={`flex items-center gap-1 whitespace-nowrap ${getPriorityColor(task.priority)}`}>
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>Приоритет: {task.priority} ({getPriorityText(task.priority)})</span>
            </div>
            {task.deadline && (
              <div className={`flex items-center gap-1 whitespace-nowrap ${getDeadlineColor(task.deadline, task.status)}`}>
                <CalendarDays className="w-4 h-4 shrink-0" />
                <span>
                  До: {new Date(task.deadline).toLocaleString('ru-RU', { 
                    year: 'numeric', 
                    month: '2-digit', 
                    day: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit'
                  })}
                  {isOverdue(task.deadline) && task.status !== 'completed' && ' (просрочено)'}
                </span>
              </div>
            )}
            {showAssignee && task.profiles && (
              <div className="flex items-center gap-1 whitespace-nowrap">
                <User className="w-4 h-4 shrink-0" />
                <span>{task.profiles.username}</span>
              </div>
            )}
          </div>
          
          <div className="flex gap-2 shrink-0">
            <TaskVerificationChat task={task} />
            {canUpdateStatus && (
              <>
                {task.status === 'pending' && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => onStatusChange?.(task.id, 'in_progress')}
                    className="whitespace-nowrap"
                  >
                    Начать
                  </Button>
                )}
                {task.status === 'in_progress' && (
                  <Button
                    size="sm"
                    onClick={handleCompleteClick}
                    className="whitespace-nowrap"
                  >
                    Завершить
                  </Button>
                )}
              </>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
    </>
  );
};

export default TaskCard;
