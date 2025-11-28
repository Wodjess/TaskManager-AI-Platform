import { useState, useRef, useEffect } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { Navigate } from 'react-router-dom';
import UserLayout from '@/components/UserLayout';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { BookOpen, Send, Loader2, Trash2, CalendarIcon } from 'lucide-react';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { format, startOfMonth, endOfMonth, addDays, differenceInDays } from 'date-fns';
import { ru } from 'date-fns/locale';
interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}
const TasksKnowledge = () => {
  const {
    user,
    loading: authLoading
  } = useAuth();
  const {
    toast
  } = useToast();
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const [startDate, setStartDate] = useState<Date>(startOfMonth(new Date()));
  const [endDate, setEndDate] = useState<Date>(addDays(startOfMonth(new Date()), 14));

  const handleStartDateChange = (date: Date | undefined) => {
    if (!date) return;
    setStartDate(date);
    
    // Если разница с endDate больше 15 дней, корректируем endDate
    if (differenceInDays(endDate, date) > 15) {
      setEndDate(addDays(date, 15));
    }
  };

  const handleEndDateChange = (date: Date | undefined) => {
    if (!date) return;
    
    // Проверяем, что разница не больше 15 дней
    if (differenceInDays(date, startDate) <= 15) {
      setEndDate(date);
    } else {
      toast({
        variant: "destructive",
        title: "Недопустимый период",
        description: "Разница между датами не должна превышать 15 дней"
      });
    }
  };
  const chatEndRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({
      behavior: "smooth"
    });
  }, [chatMessages]);
  const handleChatSend = async () => {
    if (!chatInput.trim() || chatLoading) return;
    const userMessage: ChatMessage = {
      role: 'user',
      content: chatInput
    };
    setChatMessages(prev => [...prev, userMessage]);
    setChatInput("");
    setChatLoading(true);
    try {
      const {
        data,
        error
      } = await supabase.functions.invoke('tasks-knowledge-chat', {
        body: {
          question: chatInput,
          chatHistory: chatMessages,
          startDate: format(startDate, 'yyyy-MM-dd'),
          endDate: format(endDate, 'yyyy-MM-dd')
        }
      });
      if (error) throw error;
      const assistantMessage: ChatMessage = {
        role: 'assistant',
        content: data.answer
      };
      setChatMessages(prev => [...prev, assistantMessage]);
    } catch (error) {
      console.error('Chat error:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось отправить сообщение"
      });
      setChatMessages(prev => prev.slice(0, -1));
    } finally {
      setChatLoading(false);
    }
  };
  const handleClearChat = () => {
    setChatMessages([]);
    toast({
      title: "История очищена",
      description: "Чат начат заново"
    });
  };
  if (authLoading) {
    return <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin" />
      </div>;
  }
  if (!user) {
    return <Navigate to="/auth" replace />;
  }
  return <UserLayout>
      <div className="max-w-5xl mx-auto">
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div className="flex-1">
                <CardTitle className="flex items-center gap-2">
                  <BookOpen className="w-5 h-5" />
                  Методичка - База знаний задач
                </CardTitle>
                <CardDescription>
                  Задавайте вопросы об истории задач и работе сотрудников
                </CardDescription>
              </div>
              {chatMessages.length > 0 && <Button variant="ghost" size="sm" onClick={handleClearChat} disabled={chatLoading}>
                  <Trash2 className="h-4 w-4 mr-2" />
                  Очистить
                </Button>}
            </div>
            
            <div className="flex items-center gap-2 pt-4 flex-wrap">
              <span className="text-sm text-muted-foreground">Период:</span>
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm" className="gap-2">
                    <CalendarIcon className="h-4 w-4" />
                    {format(startDate, 'dd.MM.yyyy', { locale: ru })}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar
                    mode="single"
                    selected={startDate}
                    onSelect={handleStartDateChange}
                    initialFocus
                    className="pointer-events-auto"
                  />
                </PopoverContent>
              </Popover>
              
              <span className="text-sm text-muted-foreground">—</span>
              
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm" className="gap-2">
                    <CalendarIcon className="h-4 w-4" />
                    {format(endDate, 'dd.MM.yyyy', { locale: ru })}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar
                    mode="single"
                    selected={endDate}
                    onSelect={handleEndDateChange}
                    disabled={(date) => {
                      return differenceInDays(date, startDate) > 15 || date < startDate;
                    }}
                    initialFocus
                    className="pointer-events-auto"
                  />
                </PopoverContent>
              </Popover>
            </div>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              <div className="border rounded-lg p-4 min-h-[500px] max-h-[600px] overflow-y-auto bg-muted/20">
                {chatMessages.length === 0 ? <div className="flex flex-col items-center justify-center h-full text-center py-12">
                    <BookOpen className="w-12 h-12 text-muted-foreground mb-4" />
                    <p className="text-muted-foreground mb-2">
                      Задайте вопрос о задачах или работе сотрудников
                    </p>
                    <p className="text-sm text-muted-foreground">Примеры: "Кто работал над авторизацией?", "Какие задачи делал Дима в прошлом месяце?"</p>
                  </div> : <div className="space-y-4">
                    {chatMessages.map((msg, idx) => <div key={idx} className={`p-4 rounded-lg ${msg.role === 'user' ? 'bg-primary text-primary-foreground ml-12' : 'bg-card border mr-12'}`}>
                        <p className="text-sm whitespace-pre-wrap leading-relaxed">{msg.content}</p>
                      </div>)}
                    {chatLoading && <div className="flex items-center gap-2 text-muted-foreground p-4">
                        <Loader2 className="h-5 w-5 animate-spin" />
                        <span className="text-sm">Анализирую базу задач...</span>
                      </div>}
                    <div ref={chatEndRef} />
                  </div>}
              </div>

              <div className="flex gap-2">
                <Input value={chatInput} onChange={e => setChatInput(e.target.value)} onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleChatSend();
                }
              }} placeholder="Например: Кто работал над системой авторизации?" disabled={chatLoading} className="flex-1" />
                <Button onClick={handleChatSend} disabled={!chatInput.trim() || chatLoading} size="icon">
                  {chatLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                </Button>
              </div>

              <div className="bg-muted/50 rounded-lg p-4 space-y-2">
                <p className="text-sm font-medium">Что умеет методичка:</p>
                <ul className="text-sm text-muted-foreground space-y-1 list-disc list-inside">
                  <li>Находит задачи по описанию или теме</li>
                  <li>Показывает историю работы каждого сотрудника</li>
                  <li>Помогает вспомнить детали прошлых решений</li>
                  <li>Отвечает на вопросы о статусе и прогрессе задач</li>
                </ul>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
    </UserLayout>;
};
export default TasksKnowledge;