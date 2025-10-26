import { useState, useEffect, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import UserLayout from '@/components/UserLayout';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import { CheckCircle, FileCode, GitBranch, Github, Play, Loader2, History, XCircle, Settings } from 'lucide-react';
import { toast } from '@/hooks/use-toast';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { TestPromptEditor } from '@/components/TestPromptEditor';

interface Task {
  id: string;
  title: string;
  description: string;
  github_repo: string;
  commit_sha: string;
  completed_at: string;
  ai_reasoning_summary: any;
  branch?: string | null;
}

interface CommitFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch: string;
  raw_url: string;
  content: string;
}

interface CommitInfo {
  sha: string;
  message: string;
  author: string;
  date: string;
  url: string;
  branch?: string | null;
}

interface CommitFilesResponse {
  files: CommitFile[];
  commit: CommitInfo;
  buildScript?: string;
}

const Tests = () => {
  const { user } = useAuth();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);
  const [commitFiles, setCommitFiles] = useState<CommitFile[]>([]);
  const [commitInfo, setCommitInfo] = useState<CommitInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [filesLoading, setFilesLoading] = useState(false);
  const [profile, setProfile] = useState<any>(null);
  const [showTestDialog, setShowTestDialog] = useState(false);
  const [startupCommands, setStartupCommands] = useState('');
  const [isRunningTests, setIsRunningTests] = useState(false);
  const [chatMessages, setChatMessages] = useState<Array<{role: string; content: string}>>([]);
  const [testResults, setTestResults] = useState<any>(null);
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const [currentRunId, setCurrentRunId] = useState<string | null>(null);
  const [testRuns, setTestRuns] = useState<any[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [showHistoryDialog, setShowHistoryDialog] = useState(false);
  const [showChatDialog, setShowChatDialog] = useState(false);
  const [buildScript, setBuildScript] = useState<string>('');
  const [fullContext, setFullContext] = useState(false);
  const eventSourceRef = useRef<EventSource | null>(null);
  const statusPollIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const sseTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    if (user) {
      fetchCompletedTasks();
      fetchUserProfile();
      fetchTestRuns();
    }
  }, [user]);

  useEffect(() => {
    if (selectedTask) {
      fetchTestRunsForTask(selectedTask.id);
    }
  }, [selectedTask]);

  // Auto-scroll to bottom when new chat messages arrive
  useEffect(() => {
    if (chatScrollRef.current && chatMessages.length > 0) {
      const scrollElement = chatScrollRef.current.querySelector('[data-radix-scroll-area-viewport]');
      if (scrollElement) {
        scrollElement.scrollTo({
          top: scrollElement.scrollHeight,
          behavior: 'smooth'
        });
      }
    }
  }, [chatMessages]);

  // Auto-open chat dialog when there are messages or a run is in progress
  useEffect(() => {
    if ((chatMessages.length > 0 || isRunningTests) && !showChatDialog) {
      setShowChatDialog(true);
    }
  }, [chatMessages.length, isRunningTests]);

  // Generate default command prompt when test dialog opens
  useEffect(() => {
    if (showTestDialog && commitFiles.length > 0) {
      const pythonFiles = commitFiles
        .filter(f => f.filename.endsWith('.py') && f.status !== 'removed')
        .map(f => f.filename);

      if (pythonFiles.length > 0) {
        const defaultPrompt = `Проверь работу скрипта, который лежит в директории: ${pythonFiles.join(', ')}. Выясни, что принимает и возвращает скрипт и напиши тест, который протестирует работу скрипта. Тест надо написать на Python. Запустить скрипт можно с помощью этих команд: ${buildScript}`;
        setStartupCommands(defaultPrompt);
      }
    }
  }, [showTestDialog, commitFiles, buildScript]);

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

  const fetchCompletedTasks = async () => {
    try {
      const { data, error } = await supabase
        .from('tasks')
        .select('*')
        .eq('assigned_to', user?.id)
        .eq('code_review_passed', true)
        .order('completed_at', { ascending: false });

      if (error) throw error;
      setTasks(data || []);
    } catch (error) {
      console.error('Error fetching completed tasks:', error);
      toast({
        variant: 'destructive',
        title: 'Ошибка',
        description: 'Не удалось загрузить задачи',
      });
    } finally {
      setLoading(false);
    }
  };

  const fetchTestRuns = async () => {
    try {
      const { data, error } = await supabase
        .from('test_runs')
        .select('*')
        .eq('user_id', user?.id)
        .order('created_at', { ascending: false })
        .limit(50);

      if (error) throw error;
      setTestRuns(data || []);
    } catch (error) {
      console.error('Error fetching test runs:', error);
    }
  };

  const fetchTestRunsForTask = async (taskId: string) => {
    try {
      const { data, error } = await supabase
        .from('test_runs')
        .select('*')
        .eq('task_id', taskId)
        .order('created_at', { ascending: false });

      if (error) throw error;
      setTestRuns(data || []);
    } catch (error) {
      console.error('Error fetching task test runs:', error);
    }
  };

  const loadRunMessages = async (runId: string) => {
    try {
      const { data, error } = await supabase
        .from('test_run_messages')
        .select('*')
        .eq('run_id', runId)
        .order('created_at', { ascending: true });

      if (error) throw error;

      setChatMessages(data.map(msg => ({
        role: msg.role,
        content: msg.content
      })));

      // Load run details
      const { data: runData } = await supabase
        .from('test_runs')
        .select('*')
        .eq('id', runId)
        .single();

      if (runData) {
        setTestResults({
          summary: runData.summary,
          tests_passed: runData.tests_passed,
          total_commands: runData.total_commands
        });

        // Update commitInfo branch if we have a task selected and branch from run
        if (selectedTask && runData.branch && runData.commit_sha === selectedTask.commit_sha) {
          setCommitInfo(prev => prev ? {
            ...prev,
            branch: runData.branch
          } : null);
        }
      }

      setSelectedRunId(runId);
      setShowChatDialog(true);
    } catch (error) {
      console.error('Error loading run messages:', error);
    }
  };

  const fetchCommitFiles = async (task: Task) => {
    if (!task.github_repo || !task.commit_sha) {
      toast({
        variant: 'destructive',
        title: 'Ошибка',
        description: 'Отсутствует информация о репозитории или коммите',
      });
      return;
    }

    setFilesLoading(true);
    try {
      const { data, error } = await supabase.functions.invoke<CommitFilesResponse>('get-commit-files', {
        body: {
          repo: task.github_repo,
          commitSha: task.commit_sha,
          branch: task.branch || undefined,
        },
      });

      if (error) throw error;
      
      setCommitFiles(data.files || []);
      setCommitInfo(data.commit);
      setBuildScript(data.buildScript || '');
    } catch (error) {
      console.error('Error fetching commit files:', error);
      toast({
        variant: 'destructive',
        title: 'Ошибка',
        description: 'Не удалось загрузить файлы коммита',
      });
    } finally {
      setFilesLoading(false);
    }
  };

  const handleTaskClick = (task: Task) => {
    setSelectedTask(task);
    setSelectedRunId(null);
    setChatMessages([]);
    setTestResults(null);
    fetchCommitFiles(task);
    fetchTestRunsForTask(task.id);
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'added':
        return 'bg-green-500/10 text-green-500';
      case 'modified':
        return 'bg-blue-500/10 text-blue-500';
      case 'removed':
        return 'bg-red-500/10 text-red-500';
      default:
        return 'bg-gray-500/10 text-gray-500';
    }
  };

  const getStatusText = (status: string) => {
    switch (status) {
      case 'added':
        return 'Добавлен';
      case 'modified':
        return 'Изменен';
      case 'removed':
        return 'Удален';
      case 'renamed':
        return 'Переименован';
      default:
        return status;
    }
  };

  // Cleanup function for stopping test run
  const cleanupTestRun = () => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
    if (statusPollIntervalRef.current) {
      clearInterval(statusPollIntervalRef.current);
      statusPollIntervalRef.current = null;
    }
    if (sseTimeoutRef.current) {
      clearTimeout(sseTimeoutRef.current);
      sseTimeoutRef.current = null;
    }
    setIsRunningTests(false);
  };

  // Poll test run status from database
  const startStatusPolling = (runId: string) => {
    if (statusPollIntervalRef.current) {
      clearInterval(statusPollIntervalRef.current);
    }

    statusPollIntervalRef.current = setInterval(async () => {
      try {
        const { data: runData } = await supabase
          .from('test_runs')
          .select('status, tests_passed, total_commands, summary')
          .eq('id', runId)
          .single();

        if (runData && (runData.status === 'completed' || runData.status === 'failed')) {
          cleanupTestRun();
          
          if (runData.status === 'failed') {
            setChatMessages(prev => [...prev, {
              role: 'system',
              content: `⚠️ Тестирование прервано: ${runData.summary || 'Неизвестная ошибка'}`
            }]);
            toast({
              variant: 'destructive',
              title: 'Тестирование прервано',
              description: runData.summary || 'Проверьте логи для деталей',
            });
          } else {
            setTestResults({
              summary: runData.summary,
              tests_passed: runData.tests_passed,
              total_commands: runData.total_commands
            });
            toast({
              title: 'Тестирование завершено',
              description: `Выполнено ${runData.total_commands || 0} команд`,
            });
          }
          
          if (selectedTask) {
            fetchTestRunsForTask(selectedTask.id);
          }
        }
      } catch (error) {
        console.error('Error polling test run status:', error);
      }
    }, 10000); // Poll every 10 seconds
  };

  const handleRunTests = async () => {
    if (!selectedTask) {
      toast({
        variant: 'destructive',
        title: 'Ошибка',
        description: 'Выберите задачу',
      });
      return;
    }

    setIsRunningTests(true);
    setChatMessages([]);
    setTestResults(null);
    setSelectedRunId(null);
    setShowTestDialog(false);

    // Set SSE timeout (5 minutes)
    sseTimeoutRef.current = setTimeout(() => {
      cleanupTestRun();
      setChatMessages(prev => [...prev, {
        role: 'system',
        content: '⏱️ Превышено время ожидания (5 минут). Проверьте историю тестов для получения статуса.'
      }]);
      toast({
        variant: 'destructive',
        title: 'Таймаут',
        description: 'Превышено время ожидания ответа от сервера',
      });
    }, 5 * 60 * 1000); // 5 minutes

    try {
      const commands = startupCommands.split('\n').filter(cmd => cmd.trim());
      const changedFiles = commitFiles
        .filter(f => f.status !== 'removed')
        .map(f => f.filename)
        .filter(f => f.endsWith('.py'));

      if (changedFiles.length === 0) {
        toast({
          variant: 'destructive',
          title: 'Ошибка',
          description: 'Нет Python файлов для тестирования',
        });
        cleanupTestRun();
        return;
      }

      // Get current session token
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        toast({
          variant: 'destructive',
          title: 'Ошибка',
          description: 'Необходимо войти в систему',
        });
        cleanupTestRun();
        return;
      }

      const response = await fetch(
        'https://jlqkeaggabfuqzskadto.supabase.co/functions/v1/run-automated-tests',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({
            repo: selectedTask.github_repo,
            branch: selectedTask.branch ?? commitInfo?.branch ?? 'main',
            commitSha: selectedTask.commit_sha,
            changedFiles,
            startupCommands: commands,
            taskId: selectedTask.id,
            taskTitle: selectedTask.title,
            taskDescription: selectedTask.description,
            fullContext,
          }),
        }
      );

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || 'Failed to start testing');
      }

      const reader = response.body?.getReader();
      const decoder = new TextDecoder();

      if (reader) {
        let buffer = '';
        let runIdForPolling: string | null = null;
        
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            console.log('SSE stream ended');
            break;
          }

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          
          // Keep the last incomplete line in buffer
          buffer = lines.pop() || '';

          for (const line of lines) {
            // Skip heartbeat events and empty lines
            if (line.startsWith('event: heartbeat') || line.trim() === '' || line.startsWith(':')) {
              continue;
            }

            if (line.startsWith('data: ')) {
              const jsonStr = line.slice(6).trim();
              if (!jsonStr) continue;
              
              try {
                const data = JSON.parse(jsonStr);
                
                if (data.type === 'run_started') {
                  setCurrentRunId(data.run_id);
                  runIdForPolling = data.run_id;
                  // Start polling status in background
                  startStatusPolling(data.run_id);
                } else if (data.type === 'chat') {
                  setChatMessages(prev => [...prev, { role: data.role, content: data.content }]);
                } else if (data.type === 'error') {
                  setChatMessages(prev => [...prev, { role: 'system', content: `❌ Ошибка: ${data.message}` }]);
                  toast({
                    variant: 'destructive',
                    title: 'Ошибка',
                    description: data.message,
                  });
                } else if (data.type === 'complete') {
                  setTestResults(data);
                  toast({
                    title: 'Тестирование завершено',
                    description: `Выполнено ${data.total_commands} команд`,
                  });
                  if (selectedTask) {
                    fetchTestRunsForTask(selectedTask.id);
                  }
                  cleanupTestRun();
                }
              } catch (e) {
                console.error('Failed to parse SSE data:', e, 'line:', jsonStr);
              }
            }
          }
        }
        
        // Stream ended, cleanup
        cleanupTestRun();
        if (selectedTask) {
          fetchTestRunsForTask(selectedTask.id);
        }
      }
    } catch (error) {
      console.error('Error running tests:', error);
      setChatMessages(prev => [...prev, {
        role: 'system',
        content: `❌ Ошибка подключения: ${error instanceof Error ? error.message : 'Неизвестная ошибка'}`
      }]);
      toast({
        variant: 'destructive',
        title: 'Ошибка',
        description: 'Не удалось запустить тестирование',
      });
      cleanupTestRun();
    }
  };

  if (loading) {
    return (
      <UserLayout username={profile?.username}>
        <div className="flex items-center justify-center min-h-[400px]">
          <div className="text-center">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
            <p className="text-muted-foreground">Загрузка...</p>
          </div>
        </div>
      </UserLayout>
    );
  }

  return (
    <UserLayout username={profile?.username}>
      <div className="container mx-auto px-4 py-8 overflow-x-hidden">
        <div className="mb-6">
          <h1 className="text-3xl font-bold mb-2">Тесты</h1>
          <p className="text-muted-foreground">
            Список успешно сданных задач с просмотром изменений в коде
          </p>
        </div>

        <Tabs defaultValue="tasks" className="w-full">
          <TabsList className="grid w-full max-w-md grid-cols-2 mb-6">
            <TabsTrigger value="tasks">
              <FileCode className="mr-2 h-4 w-4" />
              Задачи и тесты
            </TabsTrigger>
            <TabsTrigger value="settings">
              <Settings className="mr-2 h-4 w-4" />
              Настройка промпта
            </TabsTrigger>
          </TabsList>

          <TabsContent value="tasks" className="mt-0">
            {tasks.length === 0 ? (
          <Card>
            <CardContent className="flex flex-col items-center justify-center py-12">
              <CheckCircle className="w-12 h-12 text-muted-foreground mb-4" />
              <p className="text-muted-foreground text-center">
                У вас пока нет успешно сданных задач
              </p>
            </CardContent>
          </Card>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 max-w-full">
            {/* Tasks List */}
            <div className="lg:col-span-1 min-w-0">
              <Card className="h-full overflow-hidden">
                <CardHeader className="pb-3">
                  <CardTitle>Задачи ({tasks.length})</CardTitle>
                </CardHeader>
                <CardContent className="p-0 overflow-hidden">
                  <ScrollArea className="max-h-[calc(100vh-300px)] min-h-[600px] w-full">
                    <ul className="p-4 flex flex-col gap-2 w-full max-w-full">
                      {tasks.map((task) => {
                        const isActive = selectedTask?.id === task.id;
                        return (
                          <li key={task.id} className="w-full max-w-full">
                            <button
                              type="button"
                              onClick={() => handleTaskClick(task)}
                              className={`w-full max-w-full text-left rounded-md px-4 py-3 transition outline-none ring-offset-background focus-visible:ring-2 focus-visible:ring-primary ${isActive ? 'bg-secondary' : 'hover:bg-muted/60'}`}
                            >
                              <div className="grid grid-cols-[auto,1fr] gap-2 items-start w-full max-w-full">
                                <CheckCircle className="w-4 h-4 text-green-500 mt-0.5 shrink-0" />
                                <div className="min-w-0 max-w-full">
                                  <p className="font-medium leading-tight break-words break-all md:break-words">
                                    {task.title}
                                  </p>
                                  <p className="text-xs text-muted-foreground">
                                    {new Date(task.completed_at).toLocaleDateString('ru-RU')}
                                  </p>
                                </div>
                              </div>
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  </ScrollArea>
                </CardContent>
              </Card>
            </div>

            {/* Files and Testing View */}
            <div className="lg:col-span-2 min-w-0">
              {selectedTask ? (
                <div className="space-y-6">
                  {/* Main Test View */}
                  <Card>
                  <CardHeader>
                    <div className="flex items-center justify-between">
                      <div className="flex-1">
                        <CardTitle className="flex items-center gap-2">
                          <FileCode className="w-5 h-5" />
                          {selectedTask.title}
                        </CardTitle>
                        {commitInfo && (
                          <div className="space-y-2 text-sm mt-2">
                            <div className="flex items-center gap-2 text-muted-foreground">
                              <Github className="w-4 h-4" />
                              <span className="font-mono">{selectedTask.github_repo}</span>
                            </div>
                            <div className="flex items-center gap-2 text-muted-foreground">
                              <GitBranch className="w-4 h-4" />
                            <span>
                              Ветка: {commitInfo.branch ?? 'неизвестна'} • Коммит: {commitInfo.sha.substring(0, 7)}
                            </span>
                            </div>
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-2 ml-4">
                        {testRuns.length > 0 && (
                          <Button
                            variant="outline"
                            size="icon"
                            onClick={() => setShowHistoryDialog(true)}
                            title="История тестирований"
                          >
                            <History className="w-4 h-4" />
                          </Button>
                        )}
                        <Button
                          onClick={() => setShowTestDialog(true)}
                          disabled={isRunningTests || filesLoading}
                        >
                          {isRunningTests ? (
                            <>
                              <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                              Тестирование...
                            </>
                          ) : (
                            <>
                              <Play className="w-4 h-4 mr-2" />
                              Протестировать
                            </>
                          )}
                        </Button>
                      </div>
                    </div>
                   </CardHeader>
                   <CardContent>
                     {/* Chat Button */}

                     {filesLoading ? (
                      <div className="flex items-center justify-center py-12">
                        <div className="text-center">
                          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
                          <p className="text-muted-foreground">Загрузка файлов...</p>
                        </div>
                      </div>
                    ) : commitFiles.length === 0 ? (
                      <div className="text-center py-12">
                        <p className="text-muted-foreground">Файлы не найдены</p>
                      </div>
                    ) : (
                      <ScrollArea className="h-[600px]">
                        <div className="space-y-4">
                          {commitFiles.map((file, index) => (
                            <div key={index} className="space-y-2">
                              <div className="flex items-center justify-between">
                                <div className="flex items-center gap-2">
                                  <FileCode className="w-4 h-4 text-muted-foreground" />
                                  <span className="font-mono text-sm">{file.filename}</span>
                                </div>
                                <Badge className={getStatusColor(file.status)}>
                                  {getStatusText(file.status)}
                                </Badge>
                              </div>
                              <div className="flex gap-4 text-xs text-muted-foreground">
                                <span className="text-green-500">+{file.additions}</span>
                                <span className="text-red-500">-{file.deletions}</span>
                                <span>{file.changes} изменений</span>
                              </div>
                              {file.content ? (
                                <div className="bg-muted rounded-md p-4 overflow-x-auto">
                                  <div className="text-xs text-muted-foreground mb-2 break-words max-w-full">
                                    Репозиторий: <span className="font-mono">{selectedTask.github_repo}</span> • Ветка: {commitInfo?.branch ?? 'неизвестна'} • Путь: <span className="font-mono">{file.filename}</span>
                                  </div>
                                    <pre className="text-xs font-mono whitespace-pre-wrap break-words">
                                    {file.content}
                                  </pre>
                                </div>
                              ) : file.patch ? (
                                <div className="bg-muted rounded-md p-4 overflow-x-auto">
                                  <div className="text-xs text-muted-foreground mb-2">
                                    Изменения (diff):
                                  </div>
                                  <pre className="text-xs font-mono whitespace-pre-wrap break-words">
                                    {file.patch}
                                  </pre>
                                </div>
                              ) : null}
                              {index < commitFiles.length - 1 && <Separator className="mt-4" />}
                            </div>
                          ))}
                        </div>
                      </ScrollArea>
                    )}
                  </CardContent>
                </Card>
                </div>
              ) : (
                <Card>
                  <CardContent className="flex flex-col items-center justify-center py-12">
                    <FileCode className="w-12 h-12 text-muted-foreground mb-4" />
                    <p className="text-muted-foreground text-center">
                      Выберите задачу для просмотра файлов
                    </p>
                  </CardContent>
                </Card>
              )}
            </div>
          </div>
        )}

        <Dialog open={showTestDialog} onOpenChange={setShowTestDialog}>
          <DialogContent className="max-w-2xl">
            <DialogHeader>
              <DialogTitle>Настройка автоматического тестирования</DialogTitle>
              <DialogDescription>
                Введите команды для справки (необязательно). GPT-5 сам решит, какие команды выполнять.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div>
                <Label htmlFor="commands">Рекомендуемые команды (необязательно)</Label>
                <Textarea
                  id="commands"
                  placeholder={`pip install -r requirements.txt\npython -m uvicorn main:app --host 0.0.0.0 --port 8000 &\nsleep 5`}
                  value={startupCommands}
                  onChange={(e) => setStartupCommands(e.target.value)}
                  className="min-h-[200px] font-mono text-sm"
                />
                <p className="text-xs text-muted-foreground mt-2">
                  GPT-5 увидит эти команды как рекомендации, но сам решит, что выполнять
                </p>
              </div>
              <div className="space-y-2">
                <div className="flex items-center space-x-2">
                  <input
                    type="checkbox"
                    id="full-context"
                    checked={fullContext}
                    onChange={(e) => setFullContext(e.target.checked)}
                    className="h-4 w-4"
                  />
                  <Label htmlFor="full-context" className="cursor-pointer">
                    Полный контекст (не обрезать файлы)
                  </Label>
                </div>
                <p className="text-sm text-muted-foreground">
                  AI получит полное содержимое файлов без обрезки. Полезно для больших файлов, но увеличивает затраты.
                </p>
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setShowTestDialog(false)}>
                  Отмена
                </Button>
                <Button onClick={() => handleRunTests()}>
                  <Play className="w-4 h-4 mr-2" />
                  Запустить тестирование
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>

        {/* History Dialog */}
        <Dialog open={showHistoryDialog} onOpenChange={setShowHistoryDialog}>
          <DialogContent className="max-w-4xl max-h-[80vh]">
            <DialogHeader>
              <DialogTitle>История тестирований</DialogTitle>
              <DialogDescription>
                Выберите запуск для просмотра чата и результатов
              </DialogDescription>
            </DialogHeader>
            <ScrollArea className="max-h-[60vh] pr-4">
              <div className="space-y-2">
                {testRuns.map((run) => (
                  <Button
                    key={run.id}
                    variant={selectedRunId === run.id ? 'secondary' : 'outline'}
                    className="w-full justify-start text-left h-auto py-3 px-4"
                    onClick={() => {
                      loadRunMessages(run.id);
                      setShowHistoryDialog(false);
                    }}
                  >
                    <div className="flex flex-col gap-2 w-full">
                      <div className="flex items-center gap-3">
                        <Badge 
                          variant={
                            run.status === 'completed' 
                              ? (run.tests_passed ? 'default' : 'destructive')
                              : run.status === 'running'
                              ? 'outline'
                              : 'secondary'
                          }
                        >
                          {run.status === 'completed' && (run.tests_passed ? '✅ Успешно' : '❌ Проблемы')}
                          {run.status === 'running' && '⏳ В процессе'}
                          {run.status === 'failed' && '💥 Ошибка'}
                        </Badge>
                        <span className="text-sm font-medium">
                          {new Date(run.created_at).toLocaleString('ru-RU', {
                            day: '2-digit',
                            month: '2-digit',
                            year: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit'
                          })}
                        </span>
                      </div>
                      {run.summary && (
                        <p className="text-sm text-muted-foreground line-clamp-2">
                          {run.summary}
                        </p>
                      )}
                      {run.total_commands > 0 && (
                        <p className="text-xs text-muted-foreground">
                          Выполнено команд: {run.total_commands}
                        </p>
                      )}
                    </div>
                  </Button>
                ))}
              </div>
            </ScrollArea>
          </DialogContent>
        </Dialog>

        {/* Chat Dialog */}
        <Dialog 
          open={showChatDialog} 
          onOpenChange={(open) => {
            // Prevent closing dialog while tests are running
            if (!open && isRunningTests) {
              return;
            }
            setShowChatDialog(open);
          }}
        >
          <DialogContent className="max-w-6xl h-[90vh] flex flex-col">
            <DialogHeader className="flex-shrink-0">
              <DialogTitle className="flex items-center gap-2">
                💬 Чат: GPT-5 Codex ↔️ Сервер
                {isRunningTests && (
                  <Badge variant="outline" className="animate-pulse">
                    <Loader2 className="w-3 h-3 mr-1 animate-spin" />
                    В процессе
                  </Badge>
                )}
              </DialogTitle>
              <DialogDescription>
                История общения между GPT-5 Codex и сервером во время тестирования
              </DialogDescription>
            </DialogHeader>
            
            <div className="flex-1 flex flex-col min-h-0 gap-4">
              {/* Test Results Summary */}
              {testResults && (
                <div className={`p-4 rounded-md border-2 flex-shrink-0 ${
                  testResults.tests_passed 
                    ? 'border-green-500/50 bg-green-500/10' 
                    : 'border-red-500/50 bg-red-500/10'
                }`}>
                  <h3 className="font-semibold mb-2 flex items-center gap-2">
                    {testResults.tests_passed ? (
                      <CheckCircle className="w-5 h-5 text-green-500" />
                    ) : (
                      <XCircle className="w-5 h-5 text-red-500" />
                    )}
                    Результаты тестирования
                  </h3>
                  <div className="space-y-2 text-sm">
                    <div>
                      <span className="font-medium">Статус:</span>{' '}
                      <Badge variant={testResults.tests_passed ? 'default' : 'destructive'}>
                        {testResults.tests_passed ? '✅ Успешно' : '❌ Есть проблемы'}
                      </Badge>
                    </div>
                    <div>
                      <span className="font-medium">Всего команд выполнено:</span> {testResults.total_commands}
                    </div>
                    <div className="mt-3 p-3 bg-muted rounded-md">
                      <p className="font-medium mb-1">Итоговый отчет:</p>
                      <p className="text-muted-foreground whitespace-pre-wrap">{testResults.summary}</p>
                    </div>
                  </div>
                </div>
              )}

              {/* Chat Messages */}
              <ScrollArea ref={chatScrollRef} className="flex-1 pr-4">
                <div className="space-y-3">
                  {chatMessages.map((msg, idx) => (
                    <div 
                      key={idx} 
                      className={`p-3 rounded-md animate-fade-in ${
                        msg.role === 'system' 
                          ? 'bg-blue-500/10 border border-blue-500/20' 
                          : msg.role === 'assistant'
                          ? 'bg-purple-500/10 border border-purple-500/20'
                          : 'bg-green-500/10 border border-green-500/20'
                      }`}
                    >
                      <div className="flex items-start gap-2">
                        <Badge variant="secondary" className="text-xs shrink-0">
                          {msg.role === 'system' ? '🖥️ Система' : msg.role === 'assistant' ? '🤖 GPT-5 Codex' : '⚙️ Сервер'}
                        </Badge>
                        <div className="text-sm whitespace-pre-wrap break-words flex-1 font-mono max-w-full">
                          {msg.content}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </ScrollArea>
            </div>
          </DialogContent>
        </Dialog>
          </TabsContent>

          <TabsContent value="settings" className="mt-0">
            <TestPromptEditor />
          </TabsContent>
        </Tabs>
      </div>
    </UserLayout>
  );
};

export default Tests;
