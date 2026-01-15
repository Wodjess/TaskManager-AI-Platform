import { useState, useRef, useEffect } from "react";
import { useAuth } from "@/hooks/useAuth";
import { Navigate } from "react-router-dom";
import UserLayout from "@/components/UserLayout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/integrations/api/client";
import { useToast } from "@/hooks/use-toast";
import { useUserRole } from "@/hooks/useUserRole";
import { useWorkspace } from "@/hooks/useWorkspace";
import { BookOpen, Send, Loader2, Trash2, RefreshCw, FileText } from "lucide-react";
import { DocumentationList, DocumentationListRef } from "@/components/DocumentationList";
import { ResizablePanelGroup, ResizablePanel, ResizableHandle } from "@/components/ui/resizable";
import TaskDescription from "@/components/TaskDescription";
interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

interface SelectedFile {
  file_path: string;
  content: string;
}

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
  }, [chatMessages]);
  const handleChatSend = async () => {
    if (!chatInput.trim() || chatLoading) return;
    const userMessage: ChatMessage = {
      role: "user",
      content: chatInput,
    };
    setChatMessages((prev) => [...prev, userMessage]);
    setChatInput("");
    setChatLoading(true);
    try {
      const { answer } = await api.post<{ answer: string }>("/edge/documentation-chat", {
        question: chatInput,
        chatHistory: chatMessages,
        workspaceId: currentWorkspaceId,
      });
      const assistantMessage: ChatMessage = {
        role: "assistant",
        content: answer,
      };
      setChatMessages((prev) => [...prev, assistantMessage]);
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
            <CardHeader>
              <div className="flex items-center justify-between">
                <div className="flex-1">
                  <CardTitle className="flex items-center gap-2">
                    <BookOpen className="w-5 h-5" />
                    {selectedFile ? selectedFile.file_path : "Методичка - База знаний документации"}
                  </CardTitle>
                  <CardDescription>
                    {selectedFile
                      ? "Просмотр содержимого документа"
                      : "Задавайте вопросы о проектах и технической документации"}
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
                      {indexingLoading ? (
                        <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      ) : (
                        <RefreshCw className="h-4 w-4 mr-2" />
                      )}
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
                  <pre className="text-sm whitespace-pre-wrap font-mono leading-relaxed">{selectedFile.content}</pre>
                </div>
              ) : (
                <div className="flex-1 flex flex-col min-h-0">
                  <div className="flex-1 border rounded-lg p-4 overflow-y-auto bg-muted/20 mb-4">
                    {chatMessages.length === 0 ? (
                      <div className="flex flex-col items-center justify-center h-full text-center py-12">
                        <BookOpen className="w-12 h-12 text-muted-foreground mb-4" />
                        <p className="text-muted-foreground mb-2">Задайте вопрос о проектах и документации</p>
                        <p className="text-sm text-muted-foreground">
                          Примеры: "Как настроить аутентификацию?", "Расскажи про архитектуру системы"
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-4">
                        {chatMessages.map((msg, idx) => (
                          <div
                            key={idx}
                            className={`p-4 rounded-lg ${msg.role === "user" ? "bg-primary text-primary-foreground ml-12" : "bg-card border mr-12"}`}
                          >
                            {msg.role === "assistant" ? (
                              <TaskDescription description={msg.content} />
                            ) : (
                              <p className="text-sm whitespace-pre-wrap leading-relaxed">{msg.content}</p>
                            )}
                          </div>
                        ))}
                        {chatLoading && (
                          <div className="flex items-center gap-2 text-muted-foreground p-4">
                            <Loader2 className="h-5 w-5 animate-spin" />
                            <span className="text-sm">Ищу ответ в документации....</span>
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
