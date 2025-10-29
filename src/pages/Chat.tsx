import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useToast } from '@/hooks/use-toast';
import { Send } from 'lucide-react';
import UserLayout from '@/components/UserLayout';

interface Message {
  id: string;
  user_id: string;
  message: string;
  created_at: string;
  profiles?: {
    username: string;
  };
}

const Chat = () => {
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [messages, setMessages] = useState<Message[]>([]);
  const [newMessage, setNewMessage] = useState('');
  const [loading, setLoading] = useState(true);
  const [username, setUsername] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      navigate('/auth');
      return;
    }

    fetchMessages();
    fetchUsername();
    const cleanup = subscribeToMessages();
    return () => cleanup?.();
  }, [user, authLoading, navigate]);

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const fetchUsername = async () => {
    if (!user) return;

    const { data, error } = await supabase
      .from('profiles')
      .select('username')
      .eq('user_id', user.id)
      .single();

    if (data) {
      setUsername(data.username || 'Пользователь');
    }
  };

  const fetchMessages = async () => {
    try {
      const { data: messagesData, error } = await supabase
        .from('chat_messages')
        .select('id, user_id, message, created_at')
        .order('created_at', { ascending: true });

      if (error) throw error;

      // Fetch usernames separately
      const userIds = [...new Set(messagesData?.map(m => m.user_id) || [])];
      const { data: profilesData } = await supabase
        .from('profiles')
        .select('user_id, username')
        .in('user_id', userIds);

      const profilesMap = new Map(
        profilesData?.map(p => [p.user_id, p.username]) || []
      );

      const messagesWithProfiles = messagesData?.map(msg => ({
        ...msg,
        profiles: { username: profilesMap.get(msg.user_id) || 'Пользователь' }
      })) || [];

      setMessages(messagesWithProfiles);
    } catch (error) {
      console.error('Error fetching messages:', error);
      toast({
        title: 'Ошибка',
        description: 'Не удалось загрузить сообщения',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  };

  const subscribeToMessages = () => {
    const channel = supabase
      .channel('chat-messages')
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'chat_messages',
        },
        async (payload) => {
          const { data: profileData } = await supabase
            .from('profiles')
            .select('username')
            .eq('user_id', payload.new.user_id)
            .single();

          const newMsg = {
            ...payload.new,
            profiles: profileData,
          } as Message;

          setMessages((prev) => [...prev, newMsg]);
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  };

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!newMessage.trim() || !user) return;

    try {
      const { error } = await supabase.from('chat_messages').insert({
        user_id: user.id,
        message: newMessage.trim(),
      });

      if (error) throw error;

      setNewMessage('');
    } catch (error) {
      console.error('Error sending message:', error);
      toast({
        title: 'Ошибка',
        description: 'Не удалось отправить сообщение',
        variant: 'destructive',
      });
    }
  };

  const formatTime = (timestamp: string) => {
    const date = new Date(timestamp);
    return date.toLocaleTimeString('ru-RU', {
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  if (!user) return null;

  return (
    <UserLayout username={username}>
      <div className="flex flex-col h-[calc(100vh-80px)]">
        <div className="bg-background border-b p-4">
          <h1 className="text-2xl font-bold">Чат</h1>
          <p className="text-sm text-muted-foreground">
            Общайтесь с другими исполнителями
          </p>
        </div>

        <ScrollArea className="flex-1 p-4">
          <div className="min-h-full">
            {loading ? (
              <div className="flex items-center justify-center min-h-[400px]">
                <p className="text-muted-foreground">Загрузка сообщений...</p>
              </div>
            ) : messages.length === 0 ? (
              <div className="flex items-center justify-center min-h-[400px]">
                <p className="text-muted-foreground">
                  Пока нет сообщений. Начните общение!
                </p>
              </div>
            ) : (
              <div className="space-y-4 pb-4">
                {messages.map((msg) => {
                  const isOwnMessage = msg.user_id === user.id;
                  return (
                    <div
                      key={msg.id}
                      className={`flex ${
                        isOwnMessage ? 'justify-end' : 'justify-start'
                      }`}
                    >
                      <div
                        className={`max-w-[70%] rounded-lg p-3 ${
                          isOwnMessage
                            ? 'bg-primary text-primary-foreground'
                            : 'bg-muted'
                        }`}
                      >
                        <div className="flex items-baseline gap-2 mb-1">
                          <span className="font-semibold text-sm">
                            {msg.profiles?.username || 'Пользователь'}
                          </span>
                          <span className="text-xs opacity-70">
                            {formatTime(msg.created_at)}
                          </span>
                        </div>
                        <p className="text-sm break-words">{msg.message}</p>
                      </div>
                    </div>
                  );
                })}
                <div ref={messagesEndRef} />
              </div>
            )}
          </div>
        </ScrollArea>

        <div className="border-t p-4 bg-background">
          <form onSubmit={handleSendMessage} className="flex gap-2">
            <Input
              value={newMessage}
              onChange={(e) => setNewMessage(e.target.value)}
              placeholder="Введите сообщение..."
              className="flex-1"
              maxLength={500}
            />
            <Button type="submit" disabled={!newMessage.trim()}>
              <Send className="w-4 h-4" />
            </Button>
          </form>
        </div>
      </div>
    </UserLayout>
  );
};

export default Chat;