import { useState, useEffect, useRef } from 'react';
import { api } from '@/integrations/api/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { Send, CheckCircle2, XCircle, Trash2, Sparkles, LayoutList } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { useUserRole } from '@/hooks/useUserRole';
import { useAuth } from '@/hooks/useAuth';
import { useWorkspace } from '@/hooks/useWorkspace';
import { CriteriaModal } from '@/components/CriteriaModal';
import type { CriteriaItem } from '@/types/criteria';

interface User {
  id: string;
  username: string | null;
  full_name: string | null;
}

interface Task {
  id: string;
  title: string;
  description: string | null;
  ai_verification_context: string | null;
  ai_full_response: any;
  ai_reasoning_summary: any;
  verification_history: any;
  file_finder_criteria?: CriteriaItem[];
}

interface Message {
  role: 'user' | 'assistant' | 'context';
  content: string;
}

export const VerificationReview = () => {
  const { user } = useAuth();
  const [users, setUsers] = useState<User[]>([]);
  const [selectedUser, setSelectedUser] = useState<User | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);
  const [showTaskDialog, setShowTaskDialog] = useState(false);
  const [showChatDialog, setShowChatDialog] = useState(false);
  const [showCriteriaDialog, setShowCriteriaDialog] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [inputMessage, setInputMessage] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [taskSearchQuery, setTaskSearchQuery] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const { toast } = useToast();
  const { isAdmin } = useUserRole(user);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const { currentWorkspaceId, loading: workspaceLoading } = useWorkspace();

  useEffect(() => {
    if (!workspaceLoading && currentWorkspaceId) {
      const loadData = async () => {
        setIsLoading(true);
        await fetchUsers();
        setIsLoading(false);
      };
      loadData();
    }
  }, [currentWorkspaceId, workspaceLoading]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const formatAttemptContext = (attempt: any, index: number) => {
    const timestamp = attempt.timestamp
      ? new Date(attempt.timestamp).toLocaleString('ru-RU')
      : 'неизвестно';
    const inferredType =
      attempt.type ||
      (attempt.commit_sha || attempt.commit_message || attempt.commit_author || attempt.files_changed
        ? 'commit'
        : attempt.result?.files_found
        ? 'file_finder'
        : attempt.result?.files
        ? 'file_upload'
        : 'commit');
    const result = attempt.result || {};

    if (inferredType === 'file_finder') {
      const filesFound = result.files_found || result.filesFound || [];
      const commitsChecked = result.commits_checked || result.commitsChecked || [];
      const feedback = result.feedback || result.reasoning || result.error;
      const passed =
        result.passed ??
        (result.confidence >= 75 && (filesFound.length > 0 || commitsChecked.length > 0));
      const lines = [
        `Попытка ${index + 1} (${timestamp}):`,
        '• Способ: File-Finder',
      ];
      if (passed !== undefined || result.confidence !== undefined) {
        lines.push(
          `• Результат: ${passed ? 'PASSED' : 'FAILED'}${
            result.confidence !== undefined ? ` (${result.confidence}%)` : ''
          }`
        );
      }
      lines.push(
        `• Найденные файлы: ${filesFound.length ? filesFound.join(', ') : 'не найдены'}`
      );
      if (commitsChecked.length > 0) {
        const commitsText = commitsChecked
          .map((commit: any) => {
            if (typeof commit === 'string') return commit;
            const repo = commit.repo || 'repo';
            const sha = (commit.commit_sha || commit.sha || '').substring(0, 7);
            return `${repo}@${sha}`;
          })
          .join(', ');
        lines.push(`• Найденные коммиты: ${commitsText}`);
      }
      if (feedback) {
        lines.push(`\nКомментарий AI:\n${feedback}`);
      }
      return lines.join('\n');
    }

    if (inferredType === 'file_upload') {
      const files = result.files || [];
      const feedback = result.feedback || result.error;
      const lines = [
        `Попытка ${index + 1} (${timestamp}):`,
        '• Способ: Загрузка файлов',
        `• Файлы: ${files.length ? files.join(', ') : 'не указаны'}`,
      ];
      if (result.repo) {
        lines.push(`• Репозиторий: ${result.repo}`);
      }
      if (result.commit_sha) {
        lines.push(`• Коммит: ${String(result.commit_sha).substring(0, 7)}`);
      }
      if (result.passed !== undefined || result.confidence !== undefined) {
        lines.push(
          `• Результат: ${result.passed ? 'PASSED' : 'FAILED'}${
            result.confidence !== undefined ? ` (${result.confidence}%)` : ''
          }`
        );
      }
      if (feedback) {
        lines.push(`\nКомментарий AI:\n${feedback}`);
      }
      return lines.join('\n');
    }

    const commitSha = attempt.commit_sha ? attempt.commit_sha.substring(0, 7) : '—';
    const commitMessage = attempt.commit_message || '—';
    const lines = [
      `Попытка ${index + 1} (${timestamp}):`,
      `• Коммит: ${commitSha} - ${commitMessage}`,
    ];
    if (attempt.commit_author) {
      lines.push(`• Автор: ${attempt.commit_author}`);
    }
    if (attempt.files_changed !== undefined && attempt.files_changed !== null) {
      lines.push(`• Файлов изменено: ${attempt.files_changed}`);
    }
    if (attempt.changes_diff) {
      lines.push(`\nИзменения в коде:\n${attempt.changes_diff}`);
    }
    return lines.join('\n');
  };

  const fetchUsers = async () => {
    if (!currentWorkspaceId) return;

    try {
      const profilesData = await api.get<{ user_id: string; username: string | null; full_name: string | null }[]>(
        `/profiles/workspace/${currentWorkspaceId}`
      );

      if (profilesData.length === 0) {
        setUsers([]);
        return;
      }

      setUsers(profilesData.map(p => ({
        id: p.user_id,
        username: p.username,
        full_name: p.full_name,
      })));
    } catch (error) {
      toast({
        title: 'Ошибка',
        description: 'Не удалось загрузить пользователей',
        variant: 'destructive',
      });
    }
  };

  const filteredUsers = users.filter((user) => {
    if (!searchQuery.trim()) return true;
    const query = searchQuery.trim().toLowerCase();
    const name = (user.full_name || '').toLowerCase();
    const username = (user.username || '').toLowerCase();
    return name.includes(query) || username.includes(query);
  });

  const fetchUserTasks = async (userId: string) => {
    if (!currentWorkspaceId) return;

    try {
      const response = await api.post<{ items: Task[] }>('/tasks/list', {
        workspace_uuid: currentWorkspaceId,
        filters: {
          assigned_to: userId,
        },
        pagination: {
          limit: 200,
          offset: 0,
        },
      });

      const filtered = response.items.filter(
        (task) =>
          task.ai_verification_context ||
          (task.verification_history &&
            Array.isArray(task.verification_history) &&
            task.verification_history.length > 0)
      );
      setTasks(filtered || []);
      setTaskSearchQuery('');
    } catch (error) {
      toast({
        title: 'Ошибка',
        description: 'Не удалось загрузить задачи',
        variant: 'destructive',
      });
    }
  };

  const handleUserClick = async (user: User) => {
    setSelectedUser(user);
    await fetchUserTasks(user.id);
    setShowTaskDialog(true);
  };

  const filteredTasks = tasks.filter((task) => {
    if (!taskSearchQuery.trim()) return true;
    const query = taskSearchQuery.trim().toLowerCase();
    const title = (task.title || '').toLowerCase();
    const description = (task.description || '').toLowerCase();
    return title.includes(query) || description.includes(query);
  });

  const handleTaskClick = (task: Task) => {
    setSelectedTask(task);
    setShowTaskDialog(false);

    if (!task.ai_verification_context) {
      toast({
        title: 'Ошибка',
        description: 'Для этого таска еще не проводилась оценка ТЗ',
        variant: 'destructive',
      });
      return;
    }

    // Initialize messages with task description context
    const initialMessages: Message[] = [
      {
        role: 'context',
        content: `Описание задачи:\n${task.description || 'Не указано'}`,
      },
    ];

    // Add each verification attempt as separate context + assistant messages
    if (task.verification_history && Array.isArray(task.verification_history) && task.verification_history.length > 0) {
      task.verification_history.forEach((attempt: any, index: number) => {
        // Add context per attempt type
        initialMessages.push({
          role: 'context',
          content: formatAttemptContext(attempt, index),
        });
        
        // Add verification result
        initialMessages.push({
          role: 'assistant',
          content: attempt.result ? JSON.stringify(attempt.result) : 'Нет данных',
        });
      });
    } else if (task.ai_full_response?.output) {
      // Fallback to old format if no history
      const messageOutput = task.ai_full_response.output.find((item: any) => item.type === 'message');
      if (messageOutput?.content) {
        const textContent = messageOutput.content.find((c: any) => c.type === 'output_text');
        if (textContent?.text) {
          try {
            const parsedResponse = JSON.parse(textContent.text);
            initialMessages.push({
              role: 'assistant',
              content: JSON.stringify(parsedResponse),
            });
          } catch {
            initialMessages.push({
              role: 'assistant',
              content: textContent.text,
            });
          }
        }
      }
    }

    setMessages(initialMessages);
    setShowChatDialog(true);
  };

  const handleSendMessage = async () => {
    if (!inputMessage.trim() || !selectedTask) return;

    const userMessage: Message = {
      role: 'user',
      content: inputMessage.trim(),
    };

    setMessages(prev => [...prev, userMessage]);
    setInputMessage('');
    setIsSending(true);

    try {
      const data = await api.post<{ response: string }>('/edge/continue-verification-chat', {
        messages: [...messages, userMessage].filter(m => m.role !== 'context').map(m => ({
          role: m.role,
          content: m.content,
        })),
        originalContext: selectedTask.ai_verification_context,
      });

      setMessages(prev => [...prev, {
        role: 'assistant',
        content: data.response,
      }]);
    } catch (error) {
      console.error('Error sending message:', error);
      toast({
        title: 'Ошибка',
        description: 'Не удалось отправить сообщение',
        variant: 'destructive',
      });
    } finally {
      setIsSending(false);
    }
  };

  const handleCloseChatDialog = () => {
    setShowChatDialog(false);
    setSelectedTask(null);
    setMessages([]);
    setInputMessage('');
    setShowCriteriaDialog(false);
  };

  const handleCriteriaSaved = (updatedCriteria: CriteriaItem[]) => {
    if (!selectedTask) return;
    setSelectedTask({ ...selectedTask, file_finder_criteria: updatedCriteria });
    setTasks(prev =>
      prev.map(task =>
        task.id === selectedTask.id
          ? { ...task, file_finder_criteria: updatedCriteria }
          : task
      )
    );
  };

  const clearVerificationHistory = async () => {
    if (!isAdmin || !selectedTask) return;

    try {
      await api.post('/tasks/update', {
        workspace_uuid: currentWorkspaceId,
        task_id: selectedTask.id,
        patch: {
          verification_history: [],
          ai_verification_context: null,
          ai_reasoning_summary: null,
          ai_full_response: null,
          last_ai_verification_at: null,
          last_ai_verification_by: null,
        },
      });

      toast({
        title: 'Успешно',
        description: 'История верификации очищена',
      });

      // Update the task in local state
      setTasks(prev => prev.map(t => 
        t.id === selectedTask.id 
          ? { ...t, verification_history: [], ai_verification_context: null }
          : t
      ));
      
      handleCloseChatDialog();
    } catch (error) {
      console.error('Error clearing verification history:', error);
      toast({
        title: 'Ошибка',
        description: 'Не удалось очистить историю верификации',
        variant: 'destructive',
      });
    }
  };

  return (
    <div className="space-y-6">
      {isLoading ? (
        <div className="flex items-center justify-center py-12">
          <div className="text-center">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
            <p className="text-muted-foreground">Загрузка пользователей...</p>
          </div>
        </div>
      ) : (
        <>
          <div className="space-y-6">
            <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
              <div>
                <h2 className="text-2xl font-bold">Проверка ТЗ</h2>
                <p className="text-muted-foreground">
                  Быстро найдите сотрудника для просмотра проверок задач
                </p>
              </div>
              <div className="w-full md:w-80 pr-1 overflow-visible">
                <Input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Поиск по имени или username"
                />
              </div>
            </div>

            <div className="rounded-lg border border-border bg-card">
              <div className="divide-y divide-border">
                {filteredUsers.length === 0 ? (
                  <div className="px-6 py-8 text-center text-sm text-muted-foreground">
                    Нет сотрудников по заданному запросу
                  </div>
                ) : (
                  filteredUsers.map((user) => (
                    <button
                      key={user.id}
                      type="button"
                      onClick={() => handleUserClick(user)}
                      className="w-full px-6 py-4 text-left transition-colors hover:bg-muted/40"
                    >
                      <div className="flex items-center justify-between gap-4">
                        <div>
                          <div className="font-medium">
                            {user.full_name || user.username || 'Без имени'}
                          </div>
                          <div className="text-sm text-muted-foreground">
                            {user.username || 'username не указан'}
                          </div>
                        </div>
                        <Badge variant="outline" className="text-xs">
                          Смотреть задачи
                        </Badge>
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>

      {/* Task Selection Dialog */}
      <Dialog open={showTaskDialog} onOpenChange={setShowTaskDialog}>
        <DialogContent className="w-[80vw] max-w-4xl p-0">
          <div className="flex items-center justify-between border-b border-border px-6 py-4">
            <div>
              <DialogTitle className="text-lg">Задачи сотрудника</DialogTitle>
              <div className="text-xs text-muted-foreground">
                {selectedUser?.full_name || selectedUser?.username}
              </div>
            </div>
          </div>
          <div className="px-6 py-5 space-y-4">
            <Input
              value={taskSearchQuery}
              onChange={(e) => setTaskSearchQuery(e.target.value)}
              placeholder="Поиск по названию или описанию"
            />
            <div className="rounded-lg border border-border bg-card">
              <div className="max-h-[60vh] overflow-y-auto divide-y divide-border">
                {filteredTasks.length === 0 ? (
                  <div className="px-6 py-8 text-center text-sm text-muted-foreground">
                    {tasks.length === 0
                      ? 'Нет задач с проведенной проверкой'
                      : 'Ничего не найдено по запросу'}
                  </div>
                ) : (
                  filteredTasks.map((task) => (
                    <button
                      key={task.id}
                      type="button"
                      onClick={() => handleTaskClick(task)}
                      className="w-full px-6 py-4 text-left transition-colors hover:bg-muted/40"
                    >
                      <div className="flex items-center justify-between gap-4">
                        <div>
                          <div className="font-medium">{task.title}</div>
                          {task.description && (
                            <div className="text-sm text-muted-foreground line-clamp-2 mt-1">
                              {task.description}
                            </div>
                          )}
                        </div>
                        <Badge variant="outline" className="text-xs">
                          Открыть
                        </Badge>
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Chat Dialog */}
      <Dialog open={showChatDialog} onOpenChange={(open) => !open && handleCloseChatDialog()}>
        <DialogContent className="w-[90vw] h-[90vh] max-w-none p-0 flex flex-col outline-none focus:outline-none focus-visible:outline-none focus:ring-0 focus-visible:ring-0 overflow-hidden">
          <div className="flex items-center justify-between border-b px-6 py-4">
            <div className="flex items-center gap-3">
              <Sparkles className="h-5 w-5 text-primary" />
              <div>
                <DialogTitle className="text-base">
                  {selectedTask?.title || 'Проверка ТЗ'}
                </DialogTitle>
                <DialogDescription>
                  История проверок и чат по задаче
                </DialogDescription>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setShowCriteriaDialog(true)}
                title="Критерии проверки"
              >
                <LayoutList className="h-4 w-4" />
              </Button>
              {isAdmin && selectedTask?.verification_history && selectedTask.verification_history.length > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={clearVerificationHistory}
                  className="text-destructive hover:text-destructive"
                >
                  <Trash2 className="h-4 w-4 mr-2" />
                  Очистить историю
                </Button>
              )}
            </div>
          </div>
          
          <div className="flex-1 flex flex-col min-h-0 p-6">
            <div className="flex-1 border rounded-lg p-4 overflow-y-auto bg-muted/20 mb-4">
              <div className="space-y-4">
              {messages.map((message, index) => {
                // Try to parse assistant messages as JSON for structured display
                let parsedContent = null;
                if (message.role === 'assistant') {
                  try {
                    parsedContent = JSON.parse(message.content);
                  } catch {
                    // Not JSON, will display as text
                  }
                }

                return (
                  <div key={index}>
                    {message.role === 'context' ? (
                      <div className="p-4 rounded-lg bg-muted/50 border border-border">
                        <div className="text-xs font-medium text-muted-foreground mb-2">
                          Контекст проверки
                        </div>
                        <div className="text-sm">
                          {message.content.split('\n\nИзменения в коде:\n').map((part, idx) => {
                            if (idx === 0) {
                              // First part - commit info
                              return <div key={idx} className="whitespace-pre-wrap mb-2">{part}</div>;
                            } else {
                              // Second part - diff code
                              return (
                                <div key={idx} className="mt-3">
                                  <div className="text-xs font-medium text-muted-foreground mb-2">
                                    Изменения в коде:
                                  </div>
                                  <div className="bg-background p-3 rounded border border-border overflow-x-auto">
                                    <pre className="text-xs font-mono whitespace-pre">{part}</pre>
                                  </div>
                                </div>
                              );
                            }
                          })}
                        </div>
                      </div>
                    ) : message.role === 'user' ? (
                      <div className="p-4 rounded-lg bg-primary/10 ml-8">
                        <div className="text-xs font-medium text-muted-foreground mb-2">
                          Вы
                        </div>
                        <div className="whitespace-pre-wrap text-sm">{message.content}</div>
                      </div>
                    ) : parsedContent ? (
                      // Structured display for verification result
                      <div className={`p-6 border rounded-lg mr-8 ${
                        parsedContent.passed ? 'border-green-500 bg-green-500/10' : 'border-red-500 bg-red-500/10'
                      }`}>
                        <div className="flex items-start gap-4">
                          {parsedContent.passed ? (
                            <CheckCircle2 className="h-8 w-8 text-green-500 shrink-0 mt-1" />
                          ) : (
                            <XCircle className="h-8 w-8 text-red-500 shrink-0 mt-1" />
                          )}
                          <div className="flex-1">
                            <div className="flex items-center gap-3 mb-3">
                              <h4 className="font-semibold text-lg">
                                {parsedContent.passed ? 'Код соответствует требованиям' : 'Обнаружены проблемы'}
                              </h4>
                              <Badge variant="outline" className="text-sm">
                                Уверенность: {parsedContent.confidence}%
                              </Badge>
                            </div>
                            <p className="text-sm mb-4 leading-relaxed">{parsedContent.feedback}</p>
                            {parsedContent.issues && parsedContent.issues.length > 0 && (
                              <div className="mt-4">
                                <p className="text-sm font-medium mb-2">Обнаруженные проблемы:</p>
                                <ul className="list-disc list-inside text-sm space-y-2">
                                  {parsedContent.issues.map((issue: string, idx: number) => (
                                    <li key={idx} className="leading-relaxed">{issue}</li>
                                  ))}
                                </ul>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    ) : (
                      // Regular text display for non-JSON responses
                      <div className="p-4 rounded-lg bg-secondary/50 mr-8">
                        <div className="text-xs font-medium text-muted-foreground mb-2">
                          Codex
                        </div>
                        <div className="whitespace-pre-wrap text-sm">{message.content}</div>
                      </div>
                    )}
                  </div>
                );
              })}
              {isSending && (
                <div className="p-4 rounded-lg bg-secondary/50 mr-8">
                  <div className="text-xs font-medium text-muted-foreground mb-2">
                    Codex
                  </div>
                  <div className="text-sm text-muted-foreground">
                    <span className="inline-block animate-pulse">Печатает</span>
                    <span className="inline-block animate-pulse animation-delay-200">.</span>
                    <span className="inline-block animate-pulse animation-delay-400">.</span>
                    <span className="inline-block animate-pulse animation-delay-600">.</span>
                  </div>
                </div>
              )}
              <div ref={messagesEndRef} />
            </div>
            </div>

            <div className="flex gap-2">
              <Input
                value={inputMessage}
                onChange={(e) => setInputMessage(e.target.value)}
                onKeyPress={(e) => e.key === 'Enter' && !e.shiftKey && handleSendMessage()}
                placeholder="Задайте вопрос о проверке..."
                disabled={isSending}
              />
              <Button
                onClick={handleSendMessage}
                disabled={!inputMessage.trim() || isSending}
                size="icon"
              >
                <Send className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <CriteriaModal
        open={showCriteriaDialog}
        onOpenChange={setShowCriteriaDialog}
        taskId={selectedTask?.id || ''}
        workspaceId={currentWorkspaceId}
        criteria={selectedTask?.file_finder_criteria || []}
        canEdit={isAdmin}
        onSaved={handleCriteriaSaved}
      />
        </>
      )}
    </div>
  );
};
