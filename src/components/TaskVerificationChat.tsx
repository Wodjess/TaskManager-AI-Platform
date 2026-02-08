import { useState, useEffect, useRef } from 'react';
import { getAccessToken } from '@/integrations/api/client';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { Send, CheckCircle2, XCircle, MessageSquare, Search, Loader2, Sparkles, ChevronDown, ChevronUp, LayoutList } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { readSSEStream, SSEEvent } from '@/utils/sse';
import MarkdownRenderer from '@/components/MarkdownRenderer';
import { CriteriaModal } from '@/components/CriteriaModal';
import { useAuth } from '@/hooks/useAuth';
import { useUserRole } from '@/hooks/useUserRole';
import { useWorkspace } from '@/hooks/useWorkspace';
import type { CriteriaItem } from '@/types/criteria';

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
    file_finder_criteria?: CriteriaItem[];
  };
}

const ToolCallIndicator = ({ toolCall }: { toolCall: ToolCall }) => {
  const getToolLabel = (name: string) => {
    const labels: Record<string, string> = {
      search_documentation: 'Поиск документации',
      web_search: 'Поиск в интернете',
      report_problem: 'Отчёт администратору',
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

export const TaskVerificationChat = ({ task }: TaskVerificationChatProps) => {
  const [showDialog, setShowDialog] = useState(false);
  const [showCriteriaDialog, setShowCriteriaDialog] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [inputMessage, setInputMessage] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [currentToolCalls, setCurrentToolCalls] = useState<ToolCall[]>([]);
  const [streamingContent, setStreamingContent] = useState('');
  const [criteria, setCriteria] = useState<CriteriaItem[]>(task.file_finder_criteria || []);
  const { toast } = useToast();
  const { user } = useAuth();
  const { isAdmin } = useUserRole(user);
  const { currentWorkspaceId } = useWorkspace();
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingContent, currentToolCalls]);

  useEffect(() => {
    setCriteria(task.file_finder_criteria || []);
  }, [task.file_finder_criteria]);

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

  const initializeMessages = () => {
    const initialMessages: Message[] = [];

    if (task.verification_history && Array.isArray(task.verification_history) && task.verification_history.length > 0) {
      task.verification_history.forEach((attempt: any, index: number) => {
        initialMessages.push({
          role: 'context',
          content: formatAttemptContext(attempt, index),
        });
        
        initialMessages.push({
          role: 'assistant',
          content: attempt.result ? JSON.stringify(attempt.result) : 'Нет данных',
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
    setShowCriteriaDialog(false);
  };

  const handleCriteriaSaved = (updatedCriteria: CriteriaItem[]) => {
    setCriteria(updatedCriteria);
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
        <DialogContent className="w-[90vw] h-[90vh] max-w-none p-0 flex flex-col outline-none focus:outline-none focus-visible:outline-none focus:ring-0 focus-visible:ring-0 overflow-hidden">
          <div className="flex items-center justify-between border-b px-6 py-4">
            <div className="flex items-center gap-3">
              <Sparkles className="h-5 w-5 text-primary" />
              <div>
                <DialogTitle className="text-base">{task.title} - Помощь с задачей</DialogTitle>
                <DialogDescription>
                  Чат с AI-помощником для получения помощи по задаче
                </DialogDescription>
              </div>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setShowCriteriaDialog(true)}
              title="Критерии проверки"
              className="mr-8"
            >
              <LayoutList className="h-4 w-4" />
            </Button>
          </div>

          <div className="flex-1 flex flex-col min-h-0 p-6">
            <div className="flex-1 border rounded-lg p-4 overflow-y-auto bg-muted/20 mb-4">
              {messages.length === 0 && !isSending && (
                <div className="flex flex-col items-center justify-center h-full text-center py-12">
                  <Sparkles className="w-12 h-12 text-muted-foreground mb-4" />
                  <p className="text-muted-foreground mb-2">Задайте вопрос по задаче</p>
                  <p className="text-sm text-muted-foreground">Я могу искать информацию в документации проекта и в интернете</p>
                </div>
              )}

              <div className="space-y-4">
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
                        <div className="ml-12">
                          <div className="p-4 rounded-lg bg-primary text-primary-foreground">
                            <p className="text-sm whitespace-pre-wrap">{message.content}</p>
                          </div>
                        </div>
                      ) : parsedContent ? (
                        <div className={`p-6 border rounded-lg mr-12 ${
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
                        <>
                          {message.toolCalls && message.toolCalls.length > 0 && (
                            <ToolCallsList toolCalls={message.toolCalls} />
                          )}
                          <div className="p-4 rounded-lg bg-card border mr-12">
                            <MarkdownRenderer content={message.content} />
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}

                {isSending && (
                  <div>
                    {currentToolCalls.length > 0 && (
                      <ToolCallsList toolCalls={currentToolCalls} />
                    )}
                    {streamingContent ? (
                      <div className="p-4 rounded-lg bg-card border mr-12">
                        <MarkdownRenderer content={streamingContent} />
                      </div>
                    ) : currentToolCalls.length === 0 ? (
                      <div className="flex items-center gap-2 text-muted-foreground p-4 mr-12">
                        <Loader2 className="h-5 w-5 animate-spin" />
                        <span className="text-sm">Думаю...</span>
                      </div>
                    ) : null}
                  </div>
                )}
                <div ref={messagesEndRef} />
              </div>
            </div>

            <div className="flex gap-2">
              <Input
                value={inputMessage}
                onChange={(e) => setInputMessage(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !isSending) {
                    e.preventDefault();
                    handleSendMessage();
                  }
                }}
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
                {isSending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      <CriteriaModal
        open={showCriteriaDialog}
        onOpenChange={setShowCriteriaDialog}
        taskId={task.id}
        workspaceId={currentWorkspaceId}
        criteria={criteria}
        canEdit={isAdmin}
        onSaved={handleCriteriaSaved}
      />
    </>
  );
};
