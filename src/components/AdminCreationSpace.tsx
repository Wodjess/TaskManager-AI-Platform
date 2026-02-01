import { useState, useRef, useEffect } from 'react';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Slider } from '@/components/ui/slider';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';
import { useToast } from '@/hooks/use-toast';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Sparkles, Send, Loader2, Trash2, CheckCircle2, XCircle, Search, ChevronDown, ChevronUp, Check, Pencil, AlertTriangle, RefreshCw, CalendarIcon } from 'lucide-react';
import MarkdownRenderer from '@/components/MarkdownRenderer';
import { api } from '@/integrations/api/client';
import { readSSEStream, SSEEvent } from '@/utils/sse';
import { format } from 'date-fns';
import { ru } from 'date-fns/locale';

/**
 * Detect hex-encoded or corrupted text from LLM hallucination.
 * Example corrupted text: "2url-3f40383c35404b 343b4f 3e473540353438"
 */
const isCorruptedText = (text: string): boolean => {
  if (!text || text.length < 10) return false;
  
  // Pattern: sequences of hex pairs separated by spaces
  const hexPattern = /([0-9a-f]{2,}\s+){3,}/i;
  if (hexPattern.test(text)) return true;
  
  // High ratio of hex-like characters
  const hexChars = (text.match(/[0-9a-f\s]/gi) || []).length;
  // Count Cyrillic and Latin letters excluding hex letters (a-f)
  const alphaChars = (text.match(/[g-zа-яёG-ZА-ЯЁ]/g) || []).length;
  
  if (text.length > 20 && hexChars > text.length * 0.6 && alphaChars < text.length * 0.2) {
    return true;
  }
  
  return false;
};

interface ToolCall {
  name: string;
  query: string;
  status: 'executing' | 'success' | 'error';
}

interface MemoryItem {
  category: string;
  key: string;
  summary: string;
  related_files?: string[];
  related_employees?: string[];
}

interface TaskPreview {
  title: string;
  description: string;
  assigned_to: string;
  assigned_to_name: string;
  assigned_to_job_title: string | null;
  priority: number;
  deadline: string | null;
}

interface TaskConfirmation {
  confirmation_id: string;
  preview: TaskPreview;
  status: 'pending' | 'confirmed' | 'cancelled';
}

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  toolCalls?: ToolCall[];
  taskConfirmations?: TaskConfirmation[];
}

const ToolCallIndicator = ({ toolCall }: { toolCall: ToolCall }) => {
  const getToolLabel = (name: string) => {
    const labels: Record<string, string> = {
      list_employees: 'Список сотрудников',
      get_employee_tasks: 'Задачи сотрудника',
      search_code: 'Поиск по коду',
      get_file_content: 'Содержимое файла',
      list_repo_files: 'Структура репозитория',
      create_task: 'Создание задачи',
      search_documentation: 'Поиск документации',
      search_old_tasks: 'Поиск задач',
      web_search: 'Поиск в интернете',
      save_to_memory: 'Сохранение в память',
    };
    return labels[name] || name;
  };

  return (
    <div className="flex items-center gap-2 text-sm bg-muted/50 rounded-lg px-3 py-2 mb-2 border border-border/50">
      {toolCall.status === 'executing' ? (
        <Loader2 className="h-4 w-4 animate-spin text-primary" />
      ) : toolCall.status === 'success' ? (
        <CheckCircle2 className="h-4 w-4 text-green-500" />
      ) : (
        <XCircle className="h-4 w-4 text-orange-500" />
      )}
      <Search className="h-3.5 w-3.5 text-muted-foreground" />
      <span className="text-muted-foreground">{getToolLabel(toolCall.name)}:</span>
      <span className="font-medium text-foreground truncate max-w-[300px]">
        {toolCall.query || 'Выполнение...'}
      </span>
    </div>
  );
};

const ToolCallsList = ({ toolCalls }: { toolCalls: ToolCall[] }) => {
  const [expanded, setExpanded] = useState(false);
  if (toolCalls.length === 0) return null;
  const visibleCalls = expanded ? toolCalls : toolCalls.slice(0, 2);
  const hasMore = toolCalls.length > 2;

  return (
    <div className="mb-2 mr-12">
      {visibleCalls.map((tc, idx) => (
        <ToolCallIndicator key={idx} toolCall={tc} />
      ))}
      {hasMore && (
        <button
          onClick={() => setExpanded(!expanded)}
          className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors px-3 py-1"
        >
          {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          <span>{expanded ? 'Свернуть' : `Ещё ${toolCalls.length - 2}`}</span>
        </button>
      )}
    </div>
  );
};


interface TaskConfirmationCardProps {
  confirmation: TaskConfirmation;
  onConfirm: (priority: number, deadline: string | null) => void;
  onEdit: () => void;
  onRequestRedo: () => void;
  isLoading: boolean;
}

const TaskConfirmationCard = ({ confirmation, onConfirm, onEdit, onRequestRedo, isLoading }: TaskConfirmationCardProps) => {
  const isCorrupted = isCorruptedText(confirmation.preview.title) || isCorruptedText(confirmation.preview.description);
  
  const [editablePriority, setEditablePriority] = useState(confirmation.preview.priority);
  const [editableDeadline, setEditableDeadline] = useState<Date | undefined>(
    confirmation.preview.deadline ? new Date(confirmation.preview.deadline) : undefined
  );
  
  const handleConfirm = () => {
    const deadlineISO = editableDeadline ? editableDeadline.toISOString() : null;
    onConfirm(editablePriority, deadlineISO);
  };
  
  return (
    <Card className={`border-2 my-4 ${isCorrupted ? 'border-destructive bg-destructive/5' : 'border-primary bg-primary/5'}`}>
      <CardHeader className="pb-3">
        <div className="flex items-center gap-2">
          {isCorrupted ? (
            <>
              <AlertTriangle className="h-5 w-5 text-destructive" />
              <CardTitle className="text-lg text-destructive">Повреждённый текст</CardTitle>
            </>
          ) : (
            <>
              <CheckCircle2 className="h-5 w-5 text-primary" />
              <CardTitle className="text-lg">Создать задачу?</CardTitle>
            </>
          )}
        </div>
        {isCorrupted && (
          <p className="text-sm text-muted-foreground mt-1">
            Текст задачи содержит повреждённые данные. Рекомендуется переделать.
          </p>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Title */}
        <div>
          <Label className="text-muted-foreground text-xs mb-1.5 block">Название</Label>
          <div className={`p-3 rounded-md border bg-background ${isCorrupted ? 'border-destructive/30' : 'border-border'}`}>
            <p className={`font-medium ${isCorrupted ? 'text-destructive/80' : ''}`}>{confirmation.preview.title}</p>
          </div>
        </div>
        
        {/* Grid: Assignee, Position, Deadline */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <Label className="text-muted-foreground text-xs mb-1.5 block">Исполнитель</Label>
            <div className="p-3 rounded-md border bg-background border-border min-h-[42px] flex items-center">
              <span>{confirmation.preview.assigned_to_name}</span>
            </div>
          </div>
          <div>
            <Label className="text-muted-foreground text-xs mb-1.5 block">Должность</Label>
            <div className="p-3 rounded-md border bg-background border-border min-h-[42px] flex items-center">
              {confirmation.preview.assigned_to_job_title ? (
                <Badge variant="outline">{confirmation.preview.assigned_to_job_title}</Badge>
              ) : (
                <span className="text-muted-foreground">—</span>
              )}
            </div>
          </div>
          <div>
            <Label className="text-muted-foreground text-xs mb-1.5 block">Дедлайн</Label>
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="outline"
                  className="w-full justify-start text-left font-normal min-h-[42px]"
                  disabled={confirmation.status !== 'pending'}
                >
                  <CalendarIcon className="mr-2 h-4 w-4 text-muted-foreground" />
                  {editableDeadline ? (
                    format(editableDeadline, 'PPP', { locale: ru })
                  ) : (
                    <span className="text-muted-foreground">Не установлен</span>
                  )}
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-auto p-0" align="start">
                <Calendar
                  mode="single"
                  selected={editableDeadline}
                  onSelect={setEditableDeadline}
                  initialFocus
                  className="pointer-events-auto"
                />
              </PopoverContent>
            </Popover>
          </div>
        </div>
        
        {/* Priority Slider */}
        <div>
          <Label className="text-muted-foreground text-xs mb-1.5 block">Приоритет</Label>
          <div className="p-3 rounded-md border bg-background border-border">
            <div className="flex items-center gap-4">
              <Slider
                value={[editablePriority]}
                onValueChange={(v) => setEditablePriority(v[0])}
                min={1}
                max={10}
                step={1}
                className="flex-1"
                disabled={confirmation.status !== 'pending'}
              />
              <span className="w-12 text-right font-medium text-sm">{editablePriority}/10</span>
            </div>
            <div className="flex justify-between text-xs text-muted-foreground mt-1.5">
              <span>Низкий</span>
              <span>Средний</span>
              <span>Высокий</span>
            </div>
          </div>
        </div>
        
        {/* Description */}
        <div>
          <Label className="text-muted-foreground text-xs mb-1.5 block">Описание</Label>
          <div className={`p-3 rounded-md border max-h-48 overflow-y-auto ${isCorrupted ? 'bg-destructive/10 border-destructive/30' : 'bg-background border-border'}`}>
            <MarkdownRenderer content={confirmation.preview.description} />
          </div>
        </div>
      </CardContent>
      <CardFooter className="gap-2 pt-3 border-t justify-end">
        {isCorrupted ? (
          <>
            <Button onClick={onRequestRedo} variant="default">
              <RefreshCw className="h-4 w-4 mr-2" />
              Переделать
            </Button>
            <Button variant="ghost" onClick={handleConfirm} disabled className="text-muted-foreground">
              <Check className="h-4 w-4 mr-2" />
              Создать (недоступно)
            </Button>
          </>
        ) : (
          <>
            <Button variant="outline" onClick={onEdit} disabled={isLoading || confirmation.status !== 'pending'}>
              <Pencil className="h-4 w-4 mr-2" />
              Изменить
            </Button>
            <Button onClick={handleConfirm} disabled={isLoading || confirmation.status !== 'pending'}>
              {isLoading ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Check className="h-4 w-4 mr-2" />}
              Создать задачу
            </Button>
          </>
        )}
      </CardFooter>
    </Card>
  );
};

const AdminCreationSpace = () => {
  const { toast } = useToast();
  const { currentWorkspaceId } = useWorkspace();
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const [currentToolCalls, setCurrentToolCalls] = useState<ToolCall[]>([]);
  const [memory, setMemory] = useState<MemoryItem[]>([]);
  const [confirmingTaskId, setConfirmingTaskId] = useState<string | null>(null);
  const [assistantStarted, setAssistantStarted] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chatMessages, currentToolCalls]);

  const handleConfirmTask = async (confirmationId: string, priority: number, deadline: string | null) => {
    setConfirmingTaskId(confirmationId);
    try {
      await api.post('/edge/creation-space-confirm-task', {
        confirmation_id: confirmationId,
        workspace_id: currentWorkspaceId,
        priority,
        deadline,
      });
      toast({ title: 'Задача создана', description: 'Задача успешно добавлена' });
      setChatMessages(prev => prev.map(msg => {
        if (msg.taskConfirmations?.some(tc => tc.confirmation_id === confirmationId)) {
          return {
            ...msg,
            taskConfirmations: msg.taskConfirmations.map(tc =>
              tc.confirmation_id === confirmationId
                ? { ...tc, status: 'confirmed' as const }
                : tc
            ),
          };
        }
        return msg;
      }));
    } catch (error) {
      toast({ variant: 'destructive', title: 'Ошибка', description: 'Не удалось создать задачу' });
    } finally {
      setConfirmingTaskId(null);
    }
  };

  const handleEditTask = (confirmationId: string) => {
    setChatInput('Измени задачу: ');
  };

  const handleRequestRedo = (confirmation: TaskConfirmation) => {
    const shortTitle = confirmation.preview.title.substring(0, 50);
    setChatInput(`Переделай задачу "${shortTitle}..." — текст повреждён, сгенерируй заново на русском языке.`);
  };

  const handleChatSend = async () => {
    if (!chatInput.trim() || chatLoading) return;

    const userMessage: ChatMessage = { role: 'user', content: chatInput };
    setChatMessages(prev => [...prev, userMessage]);
    setChatInput('');
    setChatLoading(true);
    setCurrentToolCalls([]);
    setAssistantStarted(false);

    try {
      const token = localStorage.getItem('access_token');
      const baseUrl = import.meta.env.VITE_API_URL || '';

      const response = await fetch(`${baseUrl}/edge/creation-space-chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify({
        question: chatInput,
        chat_history: chatMessages.map(m => ({ role: m.role, content: m.content })),
        workspace_id: currentWorkspaceId,
        memory: memory,
      }),
      });

      if (!response.ok) throw new Error('Failed to send message');

      const reader = response.body?.getReader();
      if (!reader) throw new Error('No response body');

      let assistantContent = '';
      const toolCalls: ToolCall[] = [];
      const taskConfirmations: TaskConfirmation[] = [];
      const seenConfirmationIds = new Set<string>();

      // Helper to update/create assistant message immediately
      const upsertAssistantMessage = () => {
        setChatMessages(prev => {
          const lastMsg = prev[prev.length - 1];
          const newMessage: ChatMessage = {
            role: 'assistant',
            content: assistantContent,
            toolCalls: toolCalls.length > 0 ? [...toolCalls] : undefined,
            taskConfirmations: taskConfirmations.length > 0 ? [...taskConfirmations] : undefined,
          };
          if (lastMsg?.role === 'assistant') {
            return prev.map((m, i) => i === prev.length - 1 ? newMessage : m);
          }
          return [...prev, newMessage];
        });
      };

      await readSSEStream(reader, {
        onEvent: (event: SSEEvent) => {
          if (event.type === 'tool_call') {
            toolCalls.push({ 
              name: event.name as string, 
              query: (event.query as string) || '', 
              status: 'executing' 
            });
            setCurrentToolCalls([...toolCalls]);
          } else if (event.type === 'tool_call_update') {
            const last = toolCalls[toolCalls.length - 1];
            if (last) last.query = event.query as string;
            setCurrentToolCalls([...toolCalls]);
          } else if (event.type === 'tool_result') {
            const last = toolCalls[toolCalls.length - 1];
            if (last) last.status = event.success ? 'success' : 'error';
            setCurrentToolCalls([...toolCalls]);
          } else if (event.type === 'task_confirmation') {
            const confirmationId = event.confirmation_id as string;
            // Deduplicate confirmations
            if (!seenConfirmationIds.has(confirmationId)) {
              seenConfirmationIds.add(confirmationId);
              taskConfirmations.push({
                confirmation_id: confirmationId,
                preview: event.task_preview as TaskPreview,
                status: 'pending',
              });
              // Immediately update UI with new confirmation card
              if (!assistantStarted) {
                setAssistantStarted(true);
              }
              upsertAssistantMessage();
            }
          } else if (event.type === 'memory_saved') {
            setMemory(prev => [...prev, event.item as MemoryItem]);
          } else if (event.type === 'content') {
            if (!assistantStarted) {
              setAssistantStarted(true);
            }
            assistantContent += event.content as string;
            upsertAssistantMessage();
          } else if (event.type === 'error') {
            throw new Error((event.content as string) || 'Unknown error');
          }
        },
        onError: (error) => {
          console.debug('[SSE] Parse error:', error);
        }
      });

      // Final update to ensure everything is saved
      if (assistantContent || taskConfirmations.length > 0) {
        upsertAssistantMessage();
      }
      setCurrentToolCalls([]);
    } catch (error) {
      console.error('Chat error:', error);
      toast({ variant: 'destructive', title: 'Ошибка', description: 'Не удалось отправить сообщение' });
      setChatMessages(prev => prev.slice(0, -1));
      setCurrentToolCalls([]);
    } finally {
      setChatLoading(false);
      setAssistantStarted(false);
    }
  };

  const handleClearChat = () => {
    setChatMessages([]);
    setCurrentToolCalls([]);
    setMemory([]);
    toast({ title: 'История очищена', description: 'Чат начат заново' });
  };

  return (
    <Card className="h-[calc(95vh-4rem)] w-[95%] flex flex-col mx-auto">
      <CardHeader>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-primary" />
            <CardTitle>Creation Space</CardTitle>
          </div>
          {chatMessages.length > 0 && (
            <Button variant="ghost" size="icon" onClick={handleClearChat} disabled={chatLoading}>
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="flex-1 flex flex-col min-h-0">
        <div className="flex-1 border rounded-lg p-4 overflow-y-auto bg-muted/20 mb-4">
          {chatMessages.length === 0 && currentToolCalls.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-center py-12">
              <Sparkles className="w-12 h-12 text-muted-foreground mb-4" />
              <p className="text-muted-foreground mb-2">Опишите, что нужно сделать</p>
              <p className="text-sm text-muted-foreground">AI поможет создать и распределить задачи</p>
            </div>
          ) : (
            <div className="space-y-4">
              {chatMessages.map((msg, idx) => {
                const isLastMessage = idx === chatMessages.length - 1;
                const isLastAssistant = msg.role === 'assistant' && isLastMessage;
                const isStreaming = isLastAssistant && chatLoading;
                const isLastUser = msg.role === 'user' && isLastMessage;
                const isUserBeforeStreamingAssistant = msg.role === 'user' && 
                  idx === chatMessages.length - 2 && 
                  chatMessages[chatMessages.length - 1]?.role === 'assistant' && 
                  chatLoading;
                
                // Показываем tool calls после user-сообщения во время загрузки
                const showInFlightToolCalls = chatLoading && currentToolCalls.length > 0 && 
                  (isLastUser || isUserBeforeStreamingAssistant);
                
                // Показываем индикатор анализа только если нет tool calls и assistant ещё не начал
                const showAnalyzingIndicator = chatLoading && currentToolCalls.length === 0 && 
                  isLastUser && !assistantStarted;

                return (
                  <div key={idx}>
                    {/* User message */}
                    {msg.role === 'user' && (
                      <div className="p-4 rounded-lg bg-primary text-primary-foreground ml-12">
                        <p className="text-sm whitespace-pre-wrap">{msg.content}</p>
                      </div>
                    )}
                    
                    {/* Tool calls ПОСЛЕ user-сообщения (во время стриминга) */}
                    {showInFlightToolCalls && (
                      <div className="mt-4">
                        <ToolCallsList toolCalls={currentToolCalls} />
                        {currentToolCalls.every(tc => tc.status !== 'executing') && !assistantStarted && (
                          <div className="flex items-center gap-2 text-muted-foreground p-4 mr-12">
                            <Loader2 className="h-5 w-5 animate-spin" />
                            <span className="text-sm">Думаю...</span>
                          </div>
                        )}
                      </div>
                    )}
                    
                    {/* Индикатор анализа */}
                    {showAnalyzingIndicator && (
                      <div className="flex items-center gap-2 text-muted-foreground p-4">
                        <Loader2 className="h-5 w-5 animate-spin" />
                        <span className="text-sm">Анализирую запрос...</span>
                      </div>
                    )}
                    
                    {/* Tool calls для завершённых сообщений (НЕ во время стриминга) */}
                    {msg.role === 'assistant' && !isStreaming && msg.toolCalls && msg.toolCalls.length > 0 && (
                      <ToolCallsList toolCalls={msg.toolCalls} />
                    )}
                    
                    {/* Task confirmations */}
                    {msg.role === 'assistant' && msg.taskConfirmations && msg.taskConfirmations.length > 0 && (
                      <div className="space-y-4">
                        {msg.taskConfirmations.map((confirmation) => (
                          <TaskConfirmationCard
                            key={confirmation.confirmation_id}
                            confirmation={confirmation}
                            onConfirm={(priority, deadline) => handleConfirmTask(confirmation.confirmation_id, priority, deadline)}
                            onEdit={() => handleEditTask(confirmation.confirmation_id)}
                            onRequestRedo={() => handleRequestRedo(confirmation)}
                            isLoading={confirmingTaskId === confirmation.confirmation_id}
                          />
                        ))}
                      </div>
                    )}
                    
                    {/* Assistant message */}
                    {msg.role === 'assistant' && (
                      <div className="p-4 rounded-lg bg-card border mr-12">
                        <MarkdownRenderer content={msg.content} isStreaming={isStreaming} />
                      </div>
                    )}
                  </div>
                );
              })}
              <div ref={chatEndRef} />
            </div>
          )}
        </div>
        <div className="flex gap-2">
          <Input
            value={chatInput}
            onChange={e => setChatInput(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !chatLoading) { e.preventDefault(); handleChatSend(); } }}
            placeholder="Опишите задачу..."
            className="flex-1"
          />
          <Button onClick={handleChatSend} disabled={chatLoading || !chatInput.trim()}>
            {chatLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
};

export default AdminCreationSpace;
