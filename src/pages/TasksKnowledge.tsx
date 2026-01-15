import { useState, useRef, useEffect } from "react";
import { useAuth } from "@/hooks/useAuth";
import { Navigate } from "react-router-dom";
import UserLayout from "@/components/UserLayout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/integrations/api/client";
import { useToast } from "@/hooks/use-toast";
import { useUserRole } from "@/hooks/useUserRole";
import { useWorkspace } from "@/hooks/useWorkspace";
import { BookOpen, Send, Loader2, Trash2, RefreshCw, Search, ChevronDown, ChevronUp } from "lucide-react";
import { DocumentationList, DocumentationListRef } from "@/components/DocumentationList";
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from "@/components/ui/resizable";
import TaskDescription from "@/components/TaskDescription";

interface ToolCall {
  name: string;
  arguments: Record<string, unknown>;
  result?: string;
}

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  toolCalls?: ToolCall[];
}

interface SelectedFile {
  file_path: string;
  content: string;
}

const ToolCallsList = ({ toolCalls, isStreaming = false }: { toolCalls: ToolCall[]; isStreaming?: boolean }) => {
  const [expanded, setExpanded] = useState(false);

  if (toolCalls.length === 0) return null;

  const visibleCalls = expanded ? toolCalls : toolCalls.slice(0, 2);
  const hiddenCount = toolCalls.length - 2;
  const allCompleted = toolCalls.every((tc) => tc.result !== undefined);

  return (
    <div className="space-y-2 mb-3">
      {visibleCalls.map((toolCall, tcIdx) => (
        <div key={tcIdx} className="flex items-center gap-2 text-xs text-muted-foreground bg-muted/50 rounded px-3 py-2">
          <Search className="h-3 w-3" />
          <span>Поиск: {String(toolCall.arguments?.query || "...")}</span>
          {toolCall.result ? (
            <span className="text-green-600">✓</span>
          ) : (
            <Loader2 className="h-3 w-3 animate-spin" />
          )}
        </div>
      ))}
      {!expanded && hiddenCount > 0 && (
        <Button
          variant="ghost"
          size="sm"
          className="text-xs h-6 px-2"
          onClick={() => setExpanded(true)}
        >
          <ChevronDown className="h-3 w-3 mr-1" />
          Ещё {hiddenCount} поиска(ов)
        </Button>
      )}
      {expanded && hiddenCount > 0 && (
        <Button
          variant="ghost"
          size="sm"
          className="text-xs h-6 px-2"
          onClick={() => setExpanded(false)}
        >
          <ChevronUp className="h-3 w-3 mr-1" />
          Свернуть
        </Button>
      )}
      {isStreaming && allCompleted && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground px-3 py-2">
          <Loader2 className="h-3 w-3 animate-spin" />
          <span>Думаю...</span>
        </div>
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
  const [chatInput, setChatInput] = useState("");
  const [chatLoading, setChatLoading] = useState(false);
  const [indexingLoading, setIndexingLoading] = useState(false);
  const [docsCount, setDocsCount] = useState<number | null>(null);
  const [selectedFile, setSelectedFile] = useState<SelectedFile | null>(null);
  const [currentToolCalls, setCurrentToolCalls] = useState<ToolCall[]>([]);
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
      const response = await api.get<{ count: number }>(
        `/documentation/embeddings/count?workspace_id=${currentWorkspaceId}`,
      );
      setDocsCount(response.count);
    } catch (error) {
      console.error("Error fetching docs count:", error);
    }
  };

  const handleIndexDocumentation = async () => {
    setIndexingLoading(true);
    try {
      const data = await api.post<{ summary: { total: number; indexed: number; updated: number; deleted: number } }>(
        "/edge/index-documentation",
      );

      toast({
        title: "Индексация завершена",
        description: `Обработано: ${data.summary.total} файлов. Новых: ${data.summary.indexed}, Обновлено: ${data.summary.updated}, Удалено: ${data.summary.deleted}`,
      });

      fetchDocsCount();
      docListRef.current?.refresh();
    } catch (error) {
      console.error("Indexing error:", error);
      toast({
        variant: "destructive",
        title: "Ошибка индексации",
        description: "Не удалось обновить индекс документации",
      });
    } finally {
      setIndexingLoading(false);
    }
  };

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({
      behavior: "smooth",
    });
  }, [chatMessages, currentToolCalls]);

  const handleChatSend = async () => {
    if (!chatInput.trim() || chatLoading) return;
    const userMessage: ChatMessage = {
      role: "user",
      content: chatInput,
    };
    setChatMessages((prev) => [...prev, userMessage]);
    setChatInput("");
    setChatLoading(true);
    setCurrentToolCalls([]);

    try {
      const response = await fetch(`${import.meta.env.VITE_API_URL || ""}/api/v1/edge/documentation-chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${localStorage.getItem("access_token")}`,
        },
        body: JSON.stringify({
          question: chatInput,
          chatHistory: chatMessages,
          workspaceId: currentWorkspaceId,
        }),
      });

      if (!response.ok) {
        throw new Error("Failed to send message");
      }

      const reader = response.body?.getReader();
      if (!reader) throw new Error("No reader available");

      const decoder = new TextDecoder();
      let buffer = "";
      let finalAnswer = "";
      const collectedToolCalls: ToolCall[] = [];

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          if (line.startsWith("data: ")) {
            const data = line.slice(6);
            if (data === "[DONE]") continue;

            try {
              const parsed = JSON.parse(data);
              if (parsed.type === "tool_call") {
                const newToolCall: ToolCall = {
                  name: parsed.name,
                  arguments: parsed.arguments,
                };
                collectedToolCalls.push(newToolCall);
                setCurrentToolCalls([...collectedToolCalls]);
              } else if (parsed.type === "tool_result") {
                const idx = collectedToolCalls.findIndex(
                  (tc) => tc.name === parsed.name && !tc.result
                );
                if (idx !== -1) {
                  collectedToolCalls[idx].result = parsed.result;
                  setCurrentToolCalls([...collectedToolCalls]);
                }
              } else if (parsed.type === "content") {
                finalAnswer += parsed.content;
              } else if (parsed.type === "answer") {
                finalAnswer = parsed.answer;
              }
            } catch (e) {
              console.error("Parse error:", e);
            }
          }
        }
      }

      const assistantMessage: ChatMessage = {
        role: "assistant",
        content: finalAnswer,
        toolCalls: collectedToolCalls,
      };
      setChatMessages((prev) => [...prev, assistantMessage]);
      setCurrentToolCalls([]);
    } catch (error) {
      console.error("Chat error:", error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось отправить сообщение",
      });
      setChatMessages((prev) => prev.slice(0, -1));
    } finally {
      setChatLoading(false);
    }
  };

  const handleClearChat = () => {
    setChatMessages([]);
    toast({
      title: "История очищена",
      description: "Чат начат заново",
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
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-4">
              <CardTitle className="flex items-center gap-2">
                <BookOpen className="w-5 h-5" />
                Методичка
              </CardTitle>
              <div className="flex items-center gap-2">
                {selectedFile && (
                  <Button variant="ghost" size="sm" onClick={() => setSelectedFile(null)}>
                    Вернуться к чату
                  </Button>
                )}
                {!selectedFile && chatMessages.length > 0 && (
                  <Button variant="ghost" size="icon" onClick={handleClearChat} disabled={chatLoading}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )}
                {!selectedFile && isAdmin && (
                  <Button variant="outline" size="sm" onClick={handleIndexDocumentation} disabled={indexingLoading}>
                    {indexingLoading ? (
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    ) : (
                      <RefreshCw className="h-4 w-4 mr-2" />
                    )}
                    Обновить индекс
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent className="flex-1 flex flex-col min-h-0">
              {selectedFile ? (
                <div className="flex-1 border rounded-lg p-4 overflow-y-auto bg-muted/20">
                  <pre className="text-sm whitespace-pre-wrap font-mono leading-relaxed">{selectedFile.content}</pre>
                </div>
              ) : (
                <div className="flex-1 flex flex-col min-h-0">
                  <div className="flex-1 border rounded-lg p-4 overflow-y-auto bg-muted/20 mb-4">
                    {chatMessages.length === 0 && currentToolCalls.length === 0 ? (
                      <div className="flex flex-col items-center justify-center h-full text-center py-12">
                        <BookOpen className="w-12 h-12 text-muted-foreground mb-4" />
                        <p className="text-muted-foreground mb-2">Задайте вопрос о проекте</p>
                        <p className="text-sm text-muted-foreground">AI найдет ответ...</p>
                      </div>
                    ) : (
                      <div className="space-y-4">
                        {chatMessages.map((msg, idx) => (
                          <div key={idx}>
                            {msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0 && !chatLoading && (
                              <ToolCallsList toolCalls={msg.toolCalls} />
                            )}
                            <div
                              className={`p-4 rounded-lg ${msg.role === "user" ? "bg-primary text-primary-foreground ml-12" : "bg-card border mr-12"}`}
                            >
                              {msg.role === "assistant" ? (
                                <TaskDescription description={msg.content} />
                              ) : (
                                <p className="text-sm whitespace-pre-wrap leading-relaxed">{msg.content}</p>
                              )}
                            </div>
                          </div>
                        ))}
                        {chatLoading && (
                          <div>
                            <ToolCallsList toolCalls={currentToolCalls} isStreaming={true} />
                            {currentToolCalls.length === 0 && (
                              <div className="flex items-center gap-2 text-muted-foreground p-4">
                                <Loader2 className="h-5 w-5 animate-spin" />
                                <span className="text-sm">Ищу ответ в документации...</span>
                              </div>
                            )}
                          </div>
                        )}
                        <div ref={chatEndRef} />
                      </div>
                    )}
                  </div>

                  <div className="flex gap-2 px-1">
                    <Input
                      value={chatInput}
                      onChange={(e) => setChatInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          handleChatSend();
                        }
                      }}
                      placeholder="Напишите что-то..."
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
