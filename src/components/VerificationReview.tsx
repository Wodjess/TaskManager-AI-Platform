import { useState, useEffect, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { Send } from 'lucide-react';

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
}

interface Message {
  role: 'user' | 'assistant' | 'context';
  content: string;
}

export const VerificationReview = () => {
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
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const loadData = async () => {
      setIsLoading(true);
      await fetchUsers();
      setIsLoading(false);
    };
    loadData();
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const fetchUsers = async () => {
    const { data: profilesData, error } = await supabase
      .from('profiles')
      .select('id, username, full_name, user_id');
    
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
    const { data, error } = await supabase
      .from('tasks')
      .select('id, title, description, ai_verification_context, ai_full_response, ai_reasoning_summary')
      .eq('assigned_to', userId)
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

    // Initialize messages with context and AI response
    const initialMessages: Message[] = [
      {
        role: 'context',
        content: task.ai_verification_context,
      },
    ];

    // Extract AI response from full response
    if (task.ai_full_response?.output) {
      const messageOutput = task.ai_full_response.output.find((item: any) => item.type === 'message');
      if (messageOutput?.content) {
        const textContent = messageOutput.content.find((c: any) => c.type === 'output_text');
        if (textContent?.text) {
          initialMessages.push({
            role: 'assistant',
            content: textContent.text,
          });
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
        <DialogContent className="max-w-2xl">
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
        <DialogContent className="max-w-4xl max-h-[80vh] flex flex-col">
          <DialogHeader>
            <DialogTitle>{selectedTask?.title}</DialogTitle>
          </DialogHeader>
          
          <div className="flex-1 overflow-y-auto pr-4 min-h-0">
            <div className="space-y-4 pb-4">
              {messages.map((message, index) => (
                <div
                  key={index}
                  className={`p-4 rounded-lg ${
                    message.role === 'context'
                      ? 'bg-muted/50 border border-border'
                      : message.role === 'user'
                      ? 'bg-primary/10 ml-8'
                      : 'bg-secondary/50 mr-8'
                  }`}
                >
                  <div className="text-xs font-medium text-muted-foreground mb-2">
                    {message.role === 'context' ? 'Контекст проверки' : message.role === 'user' ? 'Вы' : 'GPT-5-Codex'}
                  </div>
                  <div className="whitespace-pre-wrap text-sm">{message.content}</div>
                </div>
              ))}
              {isSending && (
                <div className="p-4 rounded-lg bg-secondary/50 mr-8">
                  <div className="text-xs font-medium text-muted-foreground mb-2">
                    GPT-5-Codex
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
