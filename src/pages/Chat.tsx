import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useToast } from '@/hooks/use-toast';
import { Send, Users, ChevronLeft } from 'lucide-react';
import UserLayout from '@/components/UserLayout';
import { cn } from '@/lib/utils';

interface Message {
  id: string;
  user_id?: string;
  sender_id?: string;
  receiver_id?: string;
  message: string;
  created_at: string;
  profiles?: {
    username: string;
  };
}

interface User {
  user_id: string;
  username: string;
  full_name: string;
}

const Chat = () => {
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [messages, setMessages] = useState<Message[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [selectedUser, setSelectedUser] = useState<User | null>(null);
  const [newMessage, setNewMessage] = useState('');
  const [loading, setLoading] = useState(true);
  const [username, setUsername] = useState('');
  const [showUserList, setShowUserList] = useState(true);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      navigate('/auth');
      return;
    }

    fetchUsername();
    fetchUsers();
    fetchMessages();
    const cleanup = subscribeToMessages();
    return () => cleanup?.();
  }, [user, authLoading, navigate, selectedUser]);

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const fetchUsername = async () => {
    if (!user) return;

    const { data } = await supabase
      .from('profiles')
      .select('username')
      .eq('user_id', user.id)
      .single();

    if (data) {
      setUsername(data.username || 'Пользователь');
    }
  };

  const fetchUsers = async () => {
    if (!user) return;

    const { data, error } = await supabase
      .from('profiles')
      .select('user_id, username, full_name')
      .neq('user_id', user.id);

    if (error) {
      console.error('Error fetching users:', error);
      return;
    }

    setUsers(data || []);
  };

  const fetchMessages = async () => {
    setLoading(true);
    try {
      if (selectedUser) {
        // Fetch private messages
        const { data: messagesData, error } = await supabase
          .from('private_messages')
          .select('id, sender_id, receiver_id, message, created_at')
          .or(`and(sender_id.eq.${user!.id},receiver_id.eq.${selectedUser.user_id}),and(sender_id.eq.${selectedUser.user_id},receiver_id.eq.${user!.id})`)
          .order('created_at', { ascending: true });

        if (error) throw error;

        const messagesWithProfiles = messagesData?.map(msg => ({
          ...msg,
          profiles: { 
            username: msg.sender_id === user!.id ? username : selectedUser.username 
          }
        })) || [];

        setMessages(messagesWithProfiles);
      } else {
        // Fetch public chat messages
        const { data: messagesData, error } = await supabase
          .from('chat_messages')
          .select('id, user_id, message, created_at')
          .order('created_at', { ascending: true });

        if (error) throw error;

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
          profiles: { username: profilesMap.get(msg.user_id!) || 'Пользователь' }
        })) || [];

        setMessages(messagesWithProfiles);
      }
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
    if (selectedUser) {
      // Subscribe to private messages
      const channel = supabase
        .channel('private-messages')
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'private_messages',
            filter: `sender_id=eq.${selectedUser.user_id},receiver_id=eq.${user!.id}`,
          },
          async (payload) => {
            const newMsg = {
              ...payload.new,
              profiles: { username: selectedUser.username },
            } as Message;
            setMessages((prev) => [...prev, newMsg]);
          }
        )
        .subscribe();

      return () => {
        supabase.removeChannel(channel);
      };
    } else {
      // Subscribe to public chat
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
    }
  };

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!newMessage.trim() || !user) return;

    try {
      if (selectedUser) {
        // Send private message
        const { error } = await supabase.from('private_messages').insert({
          sender_id: user.id,
          receiver_id: selectedUser.user_id,
          message: newMessage.trim(),
        });

        if (error) throw error;
      } else {
        // Send public message
        const { error } = await supabase.from('chat_messages').insert({
          user_id: user.id,
          message: newMessage.trim(),
        });

        if (error) throw error;
      }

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

  const handleUserSelect = (user: User) => {
    setSelectedUser(user);
    setShowUserList(false);
  };

  const handleBackToList = () => {
    setSelectedUser(null);
    setShowUserList(true);
  };

  if (!user) return null;

  return (
    <UserLayout username={username}>
      <div className="flex h-[calc(100vh-80px)] gap-0">
        {/* User List Sidebar */}
        <div
          className={cn(
            'border-r bg-card transition-all duration-300',
            showUserList ? 'w-64' : 'w-0 overflow-hidden'
          )}
        >
          <div className="p-4 border-b">
            <h2 className="font-semibold flex items-center gap-2">
              <Users className="w-4 h-4" />
              Исполнители
            </h2>
          </div>
          <ScrollArea className="h-[calc(100vh-200px)]">
            {/* General Chat Option */}
            <button
              onClick={() => {
                setSelectedUser(null);
                setShowUserList(false);
              }}
              className={cn(
                'w-full p-4 text-left hover:bg-muted transition-colors border-b',
                !selectedUser && 'bg-muted'
              )}
            >
              <div className="flex items-center gap-2">
                <Users className="w-4 h-4" />
                <div>
                  <div className="font-medium">Общий чат</div>
                  <div className="text-xs text-muted-foreground">
                    Все исполнители
                  </div>
                </div>
              </div>
            </button>

            {/* User List */}
            {users.map((u) => (
              <button
                key={u.user_id}
                onClick={() => handleUserSelect(u)}
                className={cn(
                  'w-full p-4 text-left hover:bg-muted transition-colors border-b',
                  selectedUser?.user_id === u.user_id && 'bg-muted'
                )}
              >
                <div className="font-medium">{u.username}</div>
                <div className="text-xs text-muted-foreground">
                  {u.full_name}
                </div>
              </button>
            ))}
          </ScrollArea>
        </div>

        {/* Chat Area */}
        <div className="flex-1 flex flex-col">
          <div className="bg-background border-b p-4 flex items-center gap-2">
            {!showUserList && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setShowUserList(true)}
              >
                <ChevronLeft className="w-4 h-4" />
              </Button>
            )}
            <div>
              <h1 className="text-xl font-bold">
                {selectedUser ? selectedUser.username : 'Общий чат'}
              </h1>
              <p className="text-xs text-muted-foreground">
                {selectedUser
                  ? `Личная переписка с ${selectedUser.full_name}`
                  : 'Общайтесь с другими исполнителями'}
              </p>
            </div>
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
                    const isOwnMessage = selectedUser
                      ? msg.sender_id === user.id
                      : msg.user_id === user.id;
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
      </div>
    </UserLayout>
  );
};

export default Chat;