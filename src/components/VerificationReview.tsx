import { useState, useEffect, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { Send, CheckCircle2, XCircle, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { useUserRole } from '@/hooks/useUserRole';
import { useAuth } from '@/hooks/useAuth';
import { useWorkspace } from '@/hooks/useWorkspace';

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
  const [messages, setMessages] = useState<Message[]>([]);
  const [inputMessage, setInputMessage] = useState('');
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

  const fetchUsers = async () => {
    if (!currentWorkspaceId) return;

    // First get workspace members
    const { data: members, error: membersError } = await supabase
      .from('workspace_members')
      .select('user_id')
      .eq('workspace_id', currentWorkspaceId);

    if (membersError) {
      toast({
        title: 'Ошибка',
        description: 'Не удалось загрузить членов workspace',
        variant: 'destructive',
      });
      return;
    }

    const userIds = members?.map(m => m.user_id) || [];
    
    if (userIds.length === 0) {
      setUsers([]);
      return;
    }

    const { data: profilesData, error } = await supabase
      .from('profiles')
      .select('id, username, full_name, user_id')
      .in('user_id', userIds);
    
    if (error) {
      toast({
        title: 'Ошибка',
        description: 'Не удалось загрузить пользователей',
        variant: 'destructive',
      });
      return;
    }

    setUsers(profilesData.map(p => ({
      id: p.user_id,
      username: p.username,
      full_name: p.full_name,
    })));
  };

  const fetchUserTasks = async (userId: string) => {
    if (!currentWorkspaceId) return;

    const { data, error } = await supabase
      .from('tasks')
      .select('id, title, description, ai_verification_context, ai_full_response, ai_reasoning_summary, verification_history')
      .eq('assigned_to', userId)
      .eq('workspace_id', currentWorkspaceId)
      .not('ai_verification_context', 'is', null);

    if (error) {
      toast({
        title: 'Ошибка',
        description: 'Не удалось загрузить задачи',
        variant: 'destructive',
      });
      return;
    }

    setTasks(data || []);
  };

  const handleUserClick = async (user: User) => {
    setSelectedUser(user);
    await fetchUserTasks(user.id);
    setShowTaskDialog(true);
  };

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
        // Add commit context with diff
        let commitContext = `Попытка ${index + 1} (${new Date(attempt.timestamp).toLocaleString('ru-RU')}):\n• Коммит: ${attempt.commit_sha?.substring(0, 7)} - ${attempt.commit_message}\n• Автор: ${attempt.commit_author}\n• Файлов изменено: ${attempt.files_changed}`;
        
        if (attempt.changes_diff) {
          commitContext += `\n\nИзменения в коде:\n${attempt.changes_diff}`;
        }
        
        initialMessages.push({
          role: 'context',
          content: commitContext,
        });
        
        // Add verification result
        initialMessages.push({
          role: 'assistant',
          content: JSON.stringify(attempt.result),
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
      const { data, error } = await supabase.functions.invoke('continue-verification-chat', {
        body: {
          messages: [...messages, userMessage].filter(m => m.role !== 'context').map(m => ({
            role: m.role,
            content: m.content,
          })),
          originalContext: selectedTask.ai_verification_context,
        },
      });

      if (error) throw error;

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
  };

  const clearVerificationHistory = async () => {
    if (!isAdmin || !selectedTask) return;

    try {
      const { error } = await supabase
        .from('tasks')
        .update({
          verification_history: [],
          ai_verification_context: null,
          ai_reasoning_summary: null,
          ai_full_response: null,
          last_ai_verification_at: null,
          last_ai_verification_by: null,
        })
        .eq('id', selectedTask.id);

      if (error) throw error;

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
          <div>
            <h2 className="text-2xl font-bold mb-4">Проверка ТЗ</h2>
            <p className="text-muted-foreground mb-6">
              Выберите пользователя для просмотра проверок его задач
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {users.map((user) => (
          <Button
            key={user.id}
            variant="outline"
            className="h-auto py-4 justify-start"
            onClick={() => handleUserClick(user)}
          >
            <div className="text-left">
              <div className="font-medium">{user.full_name || user.username || 'Без имени'}</div>
              <div className="text-sm text-muted-foreground">{user.username}</div>
            </div>
          </Button>
        ))}
      </div>

      {/* Task Selection Dialog */}
      <Dialog open={showTaskDialog} onOpenChange={setShowTaskDialog}>
        <DialogContent className="w-[80vw] max-w-none">
          <DialogHeader>
            <DialogTitle>
              Выберите задачу - {selectedUser?.full_name || selectedUser?.username}
            </DialogTitle>
          </DialogHeader>
          <ScrollArea className="max-h-[60vh]">
            <div className="space-y-2">
              {tasks.length === 0 ? (
                <p className="text-muted-foreground text-center py-8">
                  Нет задач с проведенной проверкой
                </p>
              ) : (
                tasks.map((task) => (
                  <Button
                    key={task.id}
                    variant="outline"
                    className="w-full h-auto py-3 justify-start text-left"
                    onClick={() => handleTaskClick(task)}
                  >
                    <div className="flex-1">
                      <div className="font-medium">{task.title}</div>
                      {task.description && (
                        <div className="text-sm text-muted-foreground line-clamp-2 mt-1">
                          {task.description}
                        </div>
                      )}
                    </div>
                  </Button>
                ))
              )}
            </div>
          </ScrollArea>
        </DialogContent>
      </Dialog>

      {/* Chat Dialog */}
      <Dialog open={showChatDialog} onOpenChange={(open) => !open && handleCloseChatDialog()}>
        <DialogContent className="w-[80vw] h-[80vh] max-w-none flex flex-col">
          <DialogHeader>
            <div className="flex items-center justify-between">
              <DialogTitle>{selectedTask?.title}</DialogTitle>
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
          </DialogHeader>
          
          <div className="flex-1 overflow-y-auto pr-4 min-h-0">
            <div className="space-y-4 pb-4">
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

          <div className="flex gap-2 pt-4 border-t">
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
        </DialogContent>
      </Dialog>
        </>
      )}
    </div>
  );
};
