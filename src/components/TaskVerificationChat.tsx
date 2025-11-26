import { useState, useEffect, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { Send, CheckCircle2, XCircle, MessageSquare } from 'lucide-react';
import { Badge } from '@/components/ui/badge';

interface Message {
  role: 'user' | 'assistant' | 'context';
  content: string;
}

interface TaskVerificationChatProps {
  task: {
    id: string;
    title: string;
    description?: string | null;
    verification_history?: any[];
    ai_verification_context?: string | null;
  };
}

export const TaskVerificationChat = ({ task }: TaskVerificationChatProps) => {
  const [showDialog, setShowDialog] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [inputMessage, setInputMessage] = useState('');
  const [isSending, setIsSending] = useState(false);
  const { toast } = useToast();
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const initializeMessages = () => {
    const initialMessages: Message[] = [
      {
        role: 'context',
        content: `Описание задачи:\n${task.description || 'Не указано'}`,
      },
    ];

    if (task.verification_history && Array.isArray(task.verification_history) && task.verification_history.length > 0) {
      task.verification_history.forEach((attempt: any, index: number) => {
        let commitContext = `Попытка ${index + 1} (${new Date(attempt.timestamp).toLocaleString('ru-RU')}):\n• Коммит: ${attempt.commit_sha?.substring(0, 7)} - ${attempt.commit_message}\n• Автор: ${attempt.commit_author}\n• Файлов изменено: ${attempt.files_changed}`;
        
        if (attempt.changes_diff) {
          commitContext += `\n\nИзменения в коде:\n${attempt.changes_diff}`;
        }
        
        initialMessages.push({
          role: 'context',
          content: commitContext,
        });
        
        initialMessages.push({
          role: 'assistant',
          content: JSON.stringify(attempt.result),
        });
      });
    } else if (task.ai_verification_context) {
      // Fallback if verification_history is empty but context exists
      initialMessages.push({
        role: 'context',
        content: 'История верификации загружается... Обновите страницу, если не видите последнюю попытку.',
      });
    }

    setMessages(initialMessages);
  };

  const handleOpen = () => {
    initializeMessages();
    setShowDialog(true);
  };

  const handleClose = () => {
    setShowDialog(false);
    setMessages([]);
    setInputMessage('');
  };

  const handleSendMessage = async () => {
    if (!inputMessage.trim()) return;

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
          originalContext: task.ai_verification_context,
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

  // Show button if there's any verification context or history
  if ((!task.verification_history || task.verification_history.length === 0) && !task.ai_verification_context) {
    return null;
  }

  return (
    <>
      <Button
        variant="outline"
        size="icon"
        onClick={handleOpen}
      >
        <MessageSquare className="h-4 w-4" />
      </Button>

      <Dialog open={showDialog} onOpenChange={(open) => !open && handleClose()}>
        <DialogContent className="w-[80vw] h-[80vh] max-w-none flex flex-col">
          <DialogHeader>
            <DialogTitle>{task.title} - Проверка кода</DialogTitle>
          </DialogHeader>
          
          <div className="flex-1 overflow-y-auto pr-4 min-h-0">
            <div className="space-y-4 pb-4">
              {messages.map((message, index) => {
                let parsedContent = null;
                if (message.role === 'assistant') {
                  try {
                    parsedContent = JSON.parse(message.content);
                  } catch {
                    // Not JSON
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
                              return <div key={idx} className="whitespace-pre-wrap mb-2">{part}</div>;
                            } else {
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
  );
};
