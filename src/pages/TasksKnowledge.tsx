import { useState, useRef, useEffect } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { Navigate } from 'react-router-dom';
import UserLayout from '@/components/UserLayout';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api } from '@/integrations/api/client';
import { useToast } from '@/hooks/use-toast';
import { useUserRole } from '@/hooks/useUserRole';
import { useWorkspace } from '@/hooks/useWorkspace';
import { BookOpen, Send, Loader2, Trash2, RefreshCw, FileText, Search, CheckCircle2, XCircle, ChevronDown, ChevronUp } from 'lucide-react';
import { DocumentationList, DocumentationListRef } from '@/components/DocumentationList';
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from '@/components/ui/resizable';
import TaskDescription from '@/components/TaskDescription';

interface ToolCall {
  name: string;
  query: string;
  status: 'searching' | 'found' | 'not_found';
}

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  toolCalls?: ToolCall[];
}

interface SelectedFile {
  file_path: string;
  content: string;
}

const ToolCallIndicator = ({ toolCall }: { toolCall: ToolCall }) => {
  return (
    <div className="flex items-center gap-2 text-sm bg-muted/50 rounded-lg px-3 py-2 mb-2 border border-border/50">
      {toolCall.status === 'searching' ? (
        <Loader2 className="h-4 w-4 animate-spin text-primary" />
      ) : toolCall.status === 'found' ? (
        <CheckCircle2 className="h-4 w-4 text-green-500" />
      ) : (
        <XCircle className="h-4 w-4 text-orange-500" />
      )}
      <Search className="h-3.5 w-3.5 text-muted-foreground" />
      <span className="text-muted-foreground">
        {toolCall.status === 'searching' ? 'Поиск: ' : toolCall.status === 'found' ? 'Найдено: ' : 'Не найдено: '}
      </span>
      <span className="font-medium text-foreground truncate max-w-[300px]">
        {toolCall.query || 'Формирование запроса...'}
      </span>
    </div>
  );
};

const ToolCallsList = ({ toolCalls }: { toolCalls: ToolCall[] }) => {
  const [expanded, setExpanded] = useState(false);
  
  if (toolCalls.length === 0) return null;
  
  const visibleCalls = expanded ? toolCalls : toolCalls.slice(0, 2);
  const hiddenCount = toolCalls.length - 2;
  const hasMore = toolCalls.length > 2;
  
  return (
    <div className="mb-2 mr-12">
      {visibleCalls.map((tc, idx) => (
        <ToolCallIndicator key={idx} toolCall={tc} />
      ))}
      {hasMore && !expanded && (
        <button
          onClick={() => setExpanded(true)}
          className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors px-3 py-1"
        >
          <ChevronDown className="h-4 w-4" />
          <span>Ещё {hiddenCount} {hiddenCount === 1 ? 'поиск' : hiddenCount < 5 ? 'поиска' : 'поисков'}</span>
        </button>
      )}
      {hasMore && expanded && (
        <button
          onClick={() => setExpanded(false)}
          className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors px-3 py-1"
        >
          <ChevronUp className="h-4 w-4" />
          <span>Свернуть</span>
        </button>
      )}
    </div>
  );
};

const TasksKnowledge = () => {
  const { user, loading: authLoading } = useAuth();
  const { toast } = useToast();
  const { isAdmin } = useUserRole(user);
  const { currentWorkspaceId } = useWorkspace();
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const [indexingLoading, setIndexingLoading] = useState(false);
  const [docsCount, setDocsCount] = useState<number | null>(null);
  const [selectedFile, setSelectedFile] = useState<SelectedFile | null>(null);
  const [currentToolCalls, setCurrentToolCalls] = useState<ToolCall[]>([]);
  const [assistantStarted, setAssistantStarted] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const docListRef = useRef<DocumentationListRef>(null);

  useEffect(() => {
    if (currentWorkspaceId) {
      fetchDocsCount();
    }
  }, [currentWorkspaceId]);

  const fetchDocsCount = async () => {
    if (!currentWorkspaceId) return;
    
    try {
      const response = await api.get<{ count: number }>(`/documentation/embeddings/count?workspace_id=${currentWorkspaceId}`);
      setDocsCount(response.count);
    } catch (error) {
      console.error('Error fetching docs count:', error);
    }
  };

  const handleIndexDocumentation = async () => {
    setIndexingLoading(true);
    try {
      const data = await api.post<{ summary: { total: number; indexed: number; updated: number; deleted: number } }>(
        '/edge/index-documentation'
      );

      toast({
        title: "Индексация завершена",
        description: `Обработано: ${data.summary.total} файлов. Новых: ${data.summary.indexed}, Обновлено: ${data.summary.updated}, Удалено: ${data.summary.deleted}`
      });

      fetchDocsCount();
      docListRef.current?.refresh();
    } catch (error) {
      console.error('Indexing error:', error);
      toast({
        variant: "destructive",
        title: "Ошибка индексации",
        description: "Не удалось обновить индекс документации"
      });
    } finally {
      setIndexingLoading(false);
    }
  };

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chatMessages, currentToolCalls]);

  const handleChatSend = async () => {
    if (!chatInput.trim() || chatLoading) return;
    
    const userMessage: ChatMessage = {
      role: 'user',
      content: chatInput
    };
    const question = chatInput;
    setChatMessages(prev => [...prev, userMessage]);
    setChatInput("");
    setChatLoading(true);
    setCurrentToolCalls([]);
    setAssistantStarted(false);

    try {
      const token = localStorage.getItem('access_token');
      const baseUrl = import.meta.env.VITE_API_URL || '';
      
      const response = await fetch(`${baseUrl}/edge/documentation-chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify({
          question,
          chatHistory: chatMessages,
          workspaceId: currentWorkspaceId,
        }),
      });

      if (!response.ok) {
        throw new Error('Failed to send message');
      }

      const reader = response.body?.getReader();
      if (!reader) {
        throw new Error('No response body');
      }

      const decoder = new TextDecoder();
      let assistantContent = '';
      const toolCalls: ToolCall[] = [];

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const chunk = decoder.decode(value, { stream: true });
        const lines = chunk.split('\n');

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const jsonStr = line.slice(6).trim();
          if (jsonStr === '[DONE]') continue;

          try {
            const event = JSON.parse(jsonStr);

            if (event.type === 'tool_call') {
              const newToolCall: ToolCall = {
                name: event.name,
                query: event.query || '',
                status: 'searching',
              };
              toolCalls.push(newToolCall);
              setCurrentToolCalls([...toolCalls]);
            } else if (event.type === 'tool_call_update') {
              const lastToolCall = toolCalls[toolCalls.length - 1];
              if (lastToolCall) {
                lastToolCall.query = event.query;
                setCurrentToolCalls([...toolCalls]);
              }
            } else if (event.type === 'tool_result') {
              const lastToolCall = toolCalls[toolCalls.length - 1];
              if (lastToolCall) {
                lastToolCall.status = event.found ? 'found' : 'not_found';
                setCurrentToolCalls([...toolCalls]);
              }
            } else if (event.type === 'content') {
              // Mark that LLM started generating content
              if (!assistantContent) {
                setAssistantStarted(true);
              }
              assistantContent += event.content;
              // Update the assistant message in real-time
              setChatMessages(prev => {
                const lastMsg = prev[prev.length - 1];
                if (lastMsg?.role === 'assistant') {
                  return prev.map((m, i) => 
                    i === prev.length - 1 
                      ? { ...m, content: assistantContent, toolCalls: [...toolCalls] }
                      : m
                  );
                }
                return [...prev, { role: 'assistant', content: assistantContent, toolCalls: [...toolCalls] }];
              });
            } else if (event.type === 'error') {
              throw new Error(event.content || 'Unknown error');
            }
          } catch (e) {
            // Ignore parse errors for incomplete chunks
            if (jsonStr !== '') {
              console.debug('Parse error for:', jsonStr, e);
            }
          }
        }
      }

      // Finalize the message if content was received
      if (assistantContent) {
        setChatMessages(prev => {
          const lastMsg = prev[prev.length - 1];
          if (lastMsg?.role === 'assistant') {
            return prev.map((m, i) => 
              i === prev.length - 1 
                ? { ...m, content: assistantContent, toolCalls: toolCalls.length > 0 ? [...toolCalls] : undefined }
                : m
            );
          }
          return [...prev, { 
            role: 'assistant', 
            content: assistantContent,
            toolCalls: toolCalls.length > 0 ? [...toolCalls] : undefined,
          }];
        });
      }

      setCurrentToolCalls([]);
    } catch (error) {
      console.error('Chat error:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось отправить сообщение"
      });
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
    toast({
      title: "История очищена",
      description: "Чат начат заново"
    });
  };

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin" />
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/auth" replace />;
  }

  return (
    <UserLayout>
      <ResizablePanelGroup direction="horizontal" className="max-w-7xl mx-auto gap-4">
        {/* Documentation List Sidebar */}
        <ResizablePanel defaultSize={25} minSize={15} maxSize={50}>
          <div className="h-[80vh] border rounded-lg overflow-hidden bg-card">
            <DocumentationList ref={docListRef} onFileSelect={setSelectedFile} workspaceId={currentWorkspaceId} />
          </div>
        </ResizablePanel>

        <ResizableHandle withHandle />

        {/* Chat Section */}
        <ResizablePanel defaultSize={75}>
          <Card className="h-[80vh] flex flex-col">
            <CardHeader>
              <div className="flex items-center justify-between">
                <div className="flex-1">
                  <CardTitle className="flex items-center gap-2">
                    <BookOpen className="w-5 h-5" />
                    {selectedFile ? selectedFile.file_path : 'Методичка - База знаний документации'}
                  </CardTitle>
                  <CardDescription>
                    {selectedFile ? 'Просмотр содержимого документа' : 'Задавайте вопросы о проектах и технической документации'}
                  </CardDescription>
                </div>
                <div className="flex items-center gap-2">
                  {selectedFile && (
                    <Button variant="ghost" size="sm" onClick={() => setSelectedFile(null)}>
                      Вернуться к чату
                    </Button>
                  )}
                  {!selectedFile && chatMessages.length > 0 && (
                    <Button variant="ghost" size="sm" onClick={handleClearChat} disabled={chatLoading}>
                      <Trash2 className="h-4 w-4 mr-2" />
                      Очистить
                    </Button>
                  )}
                  {!selectedFile && isAdmin && (
                    <Button variant="outline" size="sm" onClick={handleIndexDocumentation} disabled={indexingLoading}>
                      {indexingLoading ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <RefreshCw className="h-4 w-4 mr-2" />}
                      Обновить индекс
                    </Button>
                  )}
                </div>
              </div>
              
              {docsCount !== null && (
                <div className="flex items-center gap-2 pt-4">
                  <FileText className="h-4 w-4 text-muted-foreground" />
                  <span className="text-sm text-muted-foreground">
                    Проиндексировано документов: <span className="font-semibold text-foreground">{docsCount}</span>
                  </span>
                </div>
              )}
            </CardHeader>

            <CardContent className="flex-1 flex flex-col min-h-0">
              {selectedFile ? (
                <div className="flex-1 border rounded-lg p-4 overflow-y-auto bg-muted/20">
                  <pre className="text-sm whitespace-pre-wrap font-mono leading-relaxed">
                    {selectedFile.content}
                  </pre>
                </div>
              ) : (
                <div className="flex-1 flex flex-col min-h-0">
                  <div className="flex-1 border rounded-lg p-4 overflow-y-auto bg-muted/20 mb-4">
                    {chatMessages.length === 0 && currentToolCalls.length === 0 ? (
                      <div className="flex flex-col items-center justify-center h-full text-center py-12">
                        <BookOpen className="w-12 h-12 text-muted-foreground mb-4" />
                        <p className="text-muted-foreground mb-2">
                          Задайте вопрос о проектах и документации
                        </p>
                        <p className="text-sm text-muted-foreground">
                          AI-агент сам найдёт нужную информацию в базе знаний
                        </p>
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
                          
                          // Determine if we should show in-flight tool calls after this user message
                          const showInFlightToolCalls = chatLoading && currentToolCalls.length > 0 && 
                            (isLastUser || isUserBeforeStreamingAssistant);
                          
                          // Show loading indicator after last user message when no tool calls yet
                          const showAnalyzingIndicator = chatLoading && currentToolCalls.length === 0 && 
                            isLastUser && !assistantStarted;
                          
                          return (
                            <div key={idx}>
                              {/* User message */}
                              {msg.role === 'user' && (
                                <div className="p-4 rounded-lg bg-primary text-primary-foreground ml-12">
                                  <p className="text-sm whitespace-pre-wrap leading-relaxed">{msg.content}</p>
                                </div>
                              )}
                              
                              {/* In-flight tool calls - shown right after the user message that triggered them */}
                              {showInFlightToolCalls && (
                                <>
                                  <ToolCallsList toolCalls={currentToolCalls} />
                                  {/* Show "Думаю..." when all searches are done but LLM hasn't started yet */}
                                  {currentToolCalls.every(tc => tc.status !== 'searching') && !assistantStarted && (
                                    <div className="flex items-center gap-2 text-muted-foreground p-4 mr-12">
                                      <Loader2 className="h-5 w-5 animate-spin" />
                                      <span className="text-sm">Думаю...</span>
                                    </div>
                                  )}
                                </>
                              )}
                              
                              {/* Loading indicator when no tool calls yet */}
                              {showAnalyzingIndicator && (
                                <div className="flex items-center gap-2 text-muted-foreground p-4">
                                  <Loader2 className="h-5 w-5 animate-spin" />
                                  <span className="text-sm">Анализирую запрос...</span>
                                </div>
                              )}
                              
                              {/* Tool calls for completed assistant messages (shown before assistant text) */}
                              {msg.role === 'assistant' && !isStreaming && msg.toolCalls && msg.toolCalls.length > 0 && (
                                <ToolCallsList toolCalls={msg.toolCalls} />
                              )}
                              
                              {/* Assistant message */}
                              {msg.role === 'assistant' && (
                                <div className="p-4 rounded-lg bg-card border mr-12">
                                  {isStreaming ? (
                                    <div className="text-sm whitespace-pre-wrap leading-relaxed">
                                      {msg.content}
                                      <span className="inline-block w-2 h-4 bg-foreground/70 animate-pulse ml-1" />
                                    </div>
                                  ) : (
                                    <TaskDescription description={msg.content} />
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                        <div ref={chatEndRef} />
                      </div>
                    )}
                  </div>

                  <div className="flex gap-2 px-1">
                    <Input
                      value={chatInput}
                      onChange={e => setChatInput(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          handleChatSend();
                        }
                      }}
                      placeholder="Например: Как работает система мониторинга?"
                      disabled={chatLoading}
                      className="flex-1"
                    />
                    <Button onClick={handleChatSend} disabled={!chatInput.trim() || chatLoading} size="icon">
                      {chatLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                    </Button>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        </ResizablePanel>
      </ResizablePanelGroup>
    </UserLayout>
  );
};

export default TasksKnowledge;
