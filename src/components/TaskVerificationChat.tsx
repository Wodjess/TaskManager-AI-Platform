import { useState, useEffect, useRef } from 'react';
import { getAccessToken } from '@/integrations/api/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { Send, CheckCircle2, XCircle, MessageSquare, Search, Globe, Loader2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { readSSEStream, SSEEvent } from '@/utils/sse';
import MarkdownRenderer from '@/components/MarkdownRenderer';

interface ToolCall {
  name: string;
  query: string;
  status: 'executing' | 'success' | 'error';
}

interface Message {
  role: 'user' | 'assistant' | 'context';
  content: string;
  toolCalls?: ToolCall[];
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

const ToolCallIndicator = ({ toolCall }: { toolCall: ToolCall }) => {
  const getToolLabel = (name: string) => {
    const labels: Record<string, string> = {
      search_documentation: 'Поиск документации',
      web_search: 'Поиск в интернете',
    };
    return labels[name] || name;
  };

  const getToolIcon = (name: string) => {
    if (name === 'search_documentation') return <Search className="h-3 w-3" />;
    if (name === 'web_search') return <Globe className="h-3 w-3" />;
    return <Search className="h-3 w-3" />;
  };

  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground bg-muted/50 px-2 py-1 rounded">
      {toolCall.status === 'executing' ? (
        <Loader2 className="h-3 w-3 animate-spin" />
      ) : toolCall.status === 'success' ? (
        <CheckCircle2 className="h-3 w-3 text-green-500" />
      ) : (
        <XCircle className="h-3 w-3 text-red-500" />
      )}
      {getToolIcon(toolCall.name)}
      <span>{getToolLabel(toolCall.name)}</span>
      {toolCall.query && <span className="text-muted-foreground/70">: {toolCall.query.substring(0, 50)}{toolCall.query.length > 50 ? '...' : ''}</span>}
    </div>
  );
};

export const TaskVerificationChat = ({ task }: TaskVerificationChatProps) => {
  const [showDialog, setShowDialog] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [inputMessage, setInputMessage] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [currentToolCalls, setCurrentToolCalls] = useState<ToolCall[]>([]);
  const [streamingContent, setStreamingContent] = useState('');
  const { toast } = useToast();
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingContent, currentToolCalls]);

  const initializeMessages = () => {
    const initialMessages: Message[] = [];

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
    setStreamingContent('');
    setCurrentToolCalls([]);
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
    setStreamingContent('');
    setCurrentToolCalls([]);

    try {
      const token = getAccessToken();
      const RAW_API_URL = import.meta.env.VITE_API_URL || 'https://dev.swifttask.ru/api/v1';
      const baseUrl = RAW_API_URL.replace(/^['"]+|['"]+$/g, '');

      const chatHistory = messages
        .filter(m => m.role !== 'context')
        .map(m => ({ role: m.role, content: m.content }));

      const response = await fetch(`${baseUrl}/edge/task-help-chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify({
          task_id: task.id,
          task_title: task.title,
          task_description: task.description,
          question: inputMessage.trim(),
          chat_history: chatHistory,
        }),
      });

      if (!response.ok) throw new Error('Failed to send message');

      const reader = response.body?.getReader();
      if (!reader) throw new Error('No response body');

      let assistantContent = '';
      const toolCalls: ToolCall[] = [];

      await readSSEStream(reader, {
        onEvent: (event: SSEEvent) => {
          if (event.type === 'tool_call') {
            toolCalls.push({
              name: event.name as string,
              query: (event.query as string) || '',
              status: 'executing',
            });
            setCurrentToolCalls([...toolCalls]);
          } else if (event.type === 'tool_result') {
            const last = toolCalls[toolCalls.length - 1];
            if (last) last.status = event.success ? 'success' : 'error';
            setCurrentToolCalls([...toolCalls]);
          } else if (event.type === 'content') {
            assistantContent += event.content as string;
            setStreamingContent(assistantContent);
          } else if (event.type === 'error') {
            throw new Error((event.content as string) || 'Unknown error');
          }
        },
        onError: (error) => {
          console.debug('[SSE] Parse error:', error);
        }
      });

      setMessages(prev => [...prev, {
        role: 'assistant',
        content: assistantContent,
        toolCalls: toolCalls.length > 0 ? [...toolCalls] : undefined,
      }]);
      setStreamingContent('');
      setCurrentToolCalls([]);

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

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={handleOpen}
        data-testid="button-task-help-chat"
        className="px-2"
      >
        <MessageSquare className="h-4 w-4" />
      </Button>

      <Dialog open={showDialog} onOpenChange={(open) => !open && handleClose()}>
        <DialogContent className="w-[80vw] h-[80vh] max-w-none flex flex-col outline-none focus:outline-none focus-visible:outline-none focus:ring-0 focus-visible:ring-0">
          <DialogHeader>
            <DialogTitle>{task.title} - Помощь с задачей</DialogTitle>
            <DialogDescription>
              Чат с AI-помощником для получения помощи по задаче
            </DialogDescription>
          </DialogHeader>
          
          <div className="flex-1 overflow-y-auto pr-4 min-h-0">
            <div className="space-y-4 pb-4">
              {messages.length === 0 && !isSending && (
                <div className="text-center text-muted-foreground py-8">
                  <MessageSquare className="h-12 w-12 mx-auto mb-4 opacity-50" />
                  <p>Задайте вопрос по задаче</p>
                  <p className="text-sm mt-2">Я могу искать информацию в документации проекта и в интернете</p>
                </div>
              )}

              {messages.map((message, index) => {
                let parsedContent = null;
                if (message.role === 'assistant') {
                  try {
                    parsedContent = JSON.parse(message.content);
                  } catch {
                    // Not JSON - it's a text response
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
                          Помошник
                        </div>
                        {message.toolCalls && message.toolCalls.length > 0 && (
                          <div className="flex flex-wrap gap-2 mb-3">
                            {message.toolCalls.map((tc, idx) => (
                              <ToolCallIndicator key={idx} toolCall={tc} />
                            ))}
                          </div>
                        )}
                        <div className="text-sm prose prose-sm dark:prose-invert max-w-none">
                          <MarkdownRenderer content={message.content} />
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}

              {isSending && (
                <div className="p-4 rounded-lg bg-secondary/50 mr-8">
                  <div className="text-xs font-medium text-muted-foreground mb-2">
                    Помошник
                  </div>
                  {currentToolCalls.length > 0 && (
                    <div className="flex flex-wrap gap-2 mb-3">
                      {currentToolCalls.map((tc, idx) => (
                        <ToolCallIndicator key={idx} toolCall={tc} />
                      ))}
                    </div>
                  )}
                  {streamingContent ? (
                    <div className="text-sm prose prose-sm dark:prose-invert max-w-none">
                      <MarkdownRenderer content={streamingContent} />
                    </div>
                  ) : currentToolCalls.length === 0 ? (
                    <div className="text-sm text-muted-foreground">
                      <span className="inline-block animate-pulse">Думаю</span>
                      <span className="inline-block animate-pulse animation-delay-200">.</span>
                      <span className="inline-block animate-pulse animation-delay-400">.</span>
                      <span className="inline-block animate-pulse animation-delay-600">.</span>
                    </div>
                  ) : null}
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
              placeholder="Задайте вопрос о задаче..."
              disabled={isSending}
              data-testid="input-task-help-message"
            />
            <Button
              onClick={handleSendMessage}
              disabled={!inputMessage.trim() || isSending}
              size="icon"
              data-testid="button-send-task-help-message"
            >
              <Send className="h-4 w-4" />
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
};
