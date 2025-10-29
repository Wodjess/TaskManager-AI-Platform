import { useState, useEffect, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useToast } from '@/hooks/use-toast';
import { Send, Users, ChevronLeft, Bell, BellOff, Phone } from 'lucide-react';
import UserLayout from '@/components/UserLayout';
import { cn } from '@/lib/utils';
import { requestNotificationPermission, showNotification, getNotificationPermission } from '@/utils/notifications';
import { playMessageSentSound, playMessageReceivedSound, playIncomingCallSound, stopIncomingCallSound } from '@/utils/sounds';
import VoiceCall from '@/components/VoiceCall';
import IncomingCallDialog from '@/components/IncomingCallDialog';
import GroupCall from '@/components/GroupCall';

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

interface ChatProps {
  noLayout?: boolean;
}

const Chat = ({ noLayout = false }: ChatProps) => {
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const { toast } = useToast();
  const [messages, setMessages] = useState<Message[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [selectedUser, setSelectedUser] = useState<User | null>(null);
  const [newMessage, setNewMessage] = useState('');
  const [loading, setLoading] = useState(true);
  const [username, setUsername] = useState('');
  const [showUserList, setShowUserList] = useState(true);
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const [activeCall, setActiveCall] = useState<{ userId: string; username: string; isIncoming: boolean } | null>(null);
  const [incomingCall, setIncomingCall] = useState<{ userId: string; username: string } | null>(null);
  const [groupCallId, setGroupCallId] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const globalNotificationChannelRef = useRef<any>(null);
  const callSignalsChannelRef = useRef<any>(null);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      navigate('/auth');
      return;
    }

    // Request notification permission on mount
    checkAndRequestNotifications();

    fetchUsername();
    fetchUsers();
    fetchMessages();
    checkActiveGroupCall();
    const cleanup = subscribeToMessages();
    
    // Set up global notification listener for all private messages
    const globalCleanup = setupGlobalNotifications();
    
    // Set up call signals listener (disabled during group call)
    const callCleanup = !groupCallId ? subscribeToCallSignals() : undefined;
    
    // Subscribe to group calls
    const groupCallCleanup = subscribeToGroupCalls();
    
    return () => {
      cleanup?.();
      globalCleanup?.();
      callCleanup?.();
      groupCallCleanup?.();
    };
  }, [user, authLoading, navigate, selectedUser, groupCallId]);

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const checkAndRequestNotifications = async () => {
    const permission = getNotificationPermission();
    
    if (permission === 'default') {
      // Show a toast asking for permission
      toast({
        title: 'Уведомления',
        description: 'Разрешите уведомления, чтобы получать сообщения',
        action: (
          <Button
            size="sm"
            onClick={async () => {
              const granted = await requestNotificationPermission();
              setNotificationsEnabled(granted);
              if (granted) {
                toast({
                  title: 'Уведомления включены',
                  description: 'Вы будете получать уведомления о новых сообщениях',
                });
              }
            }}
          >
            Разрешить
          </Button>
        ),
      });
    } else if (permission === 'granted') {
      setNotificationsEnabled(true);
    }
  };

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

  const setupGlobalNotifications = () => {
    if (!user) return;

    // Clean up existing channel
    if (globalNotificationChannelRef.current) {
      supabase.removeChannel(globalNotificationChannelRef.current);
    }

    // Subscribe to all private messages where user is receiver with unique channel name
    const channelName = `global-private-messages-${user.id}-${Date.now()}`;
    const channel = supabase
      .channel(channelName)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'private_messages',
          filter: `receiver_id=eq.${user.id}`,
        },
        async (payload) => {
          console.log('Global notification for private message:', payload);
          // Don't show notification if user is already viewing this chat
          if (selectedUser?.user_id === payload.new.sender_id) {
            return;
          }

          // Play received message sound
          playMessageReceivedSound();

          // Fetch sender info
          const { data: senderProfile } = await supabase
            .from('profiles')
            .select('username, full_name')
            .eq('user_id', payload.new.sender_id)
            .single();

          // Show notification
          if (notificationsEnabled && senderProfile) {
            showNotification(
              `Новое сообщение от ${senderProfile.username}`,
              {
                body: payload.new.message.substring(0, 100),
                tag: `chat-${payload.new.sender_id}`,
                requireInteraction: false,
              }
            );
          }
        }
      )
      .subscribe((status) => {
        console.log('Global notifications subscription status:', status);
      });

    globalNotificationChannelRef.current = channel;

    return () => {
      if (globalNotificationChannelRef.current) {
        supabase.removeChannel(globalNotificationChannelRef.current);
        globalNotificationChannelRef.current = null;
      }
    };
  };

  const subscribeToMessages = () => {
    if (selectedUser) {
      // Subscribe to private messages with unique channel name
      const channelName = `private-messages-${user!.id}-${selectedUser.user_id}-${Date.now()}`;
      const channel = supabase
        .channel(channelName)
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'private_messages',
            filter: `sender_id=eq.${selectedUser.user_id},receiver_id=eq.${user!.id}`,
          },
          async (payload) => {
            console.log('Received private message:', payload);
            // Play sound for received message
            playMessageReceivedSound();
            
            const newMsg = {
              ...payload.new,
              profiles: { username: selectedUser.username },
            } as Message;
            setMessages((prev) => [...prev, newMsg]);
          }
        )
        .subscribe((status) => {
          console.log('Private messages subscription status:', status);
        });

      return () => {
        supabase.removeChannel(channel);
      };
    } else {
      // Subscribe to public chat with unique channel name
      const channelName = `chat-messages-${user!.id}-${Date.now()}`;
      const channel = supabase
        .channel(channelName)
        .on(
          'postgres_changes',
          {
            event: 'INSERT',
            schema: 'public',
            table: 'chat_messages',
          },
          async (payload) => {
            console.log('Received public message:', payload);
            // Play sound only if message is from another user
            if (payload.new.user_id !== user!.id) {
              playMessageReceivedSound();
            }
            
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
        .subscribe((status) => {
          console.log('Public messages subscription status:', status);
        });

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
        const { data, error } = await supabase.from('private_messages').insert({
          sender_id: user.id,
          receiver_id: selectedUser.user_id,
          message: newMessage.trim(),
        }).select().single();

        if (error) throw error;

        // Add message locally immediately
        if (data) {
          const newMsg = {
            ...data,
            profiles: { username: username },
          } as Message;
          setMessages((prev) => [...prev, newMsg]);
        }
      } else {
        // Send public message
        const { data, error } = await supabase.from('chat_messages').insert({
          user_id: user.id,
          message: newMessage.trim(),
        }).select().single();

        if (error) throw error;

        // Add message locally immediately
        if (data) {
          const newMsg = {
            ...data,
            profiles: { username: username },
          } as Message;
          setMessages((prev) => [...prev, newMsg]);
        }
      }

      // Play sound after successful send
      playMessageSentSound();
      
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

  const subscribeToCallSignals = () => {
    if (!user) return;

    // Clean up existing channel
    if (callSignalsChannelRef.current) {
      supabase.removeChannel(callSignalsChannelRef.current);
    }

    const channelName = `incoming-calls-${user.id}-${Date.now()}`;
    const channel = supabase
      .channel(channelName)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'call_signals',
          filter: `receiver_id=eq.${user.id}`,
        },
        async (payload) => {
          console.log('Incoming call signal:', payload);
          if (payload.new.signal_type === 'offer') {
            // Fetch caller info
            const { data: callerProfile } = await supabase
              .from('profiles')
              .select('username')
              .eq('user_id', payload.new.caller_id)
              .single();

            if (callerProfile) {
              setIncomingCall({
                userId: payload.new.caller_id,
                username: callerProfile.username,
              });
              playIncomingCallSound();
            }
          }
        }
      )
      .subscribe((status) => {
        console.log('Call signals subscription status:', status);
      });

    callSignalsChannelRef.current = channel;

    return () => {
      if (callSignalsChannelRef.current) {
        supabase.removeChannel(callSignalsChannelRef.current);
        callSignalsChannelRef.current = null;
      }
    };
  };

  const handleStartCall = () => {
    if (!selectedUser) return;
    
    setActiveCall({
      userId: selectedUser.user_id,
      username: selectedUser.username,
      isIncoming: false,
    });
  };

  const handleAcceptCall = () => {
    if (!incomingCall) return;
    
    stopIncomingCallSound();
    setActiveCall({
      ...incomingCall,
      isIncoming: true,
    });
    setIncomingCall(null);
  };

  const handleRejectCall = async () => {
    if (!incomingCall) return;

    stopIncomingCallSound();
    // Send call-end signal
    await supabase.from('call_signals').insert([{
      caller_id: user!.id,
      receiver_id: incomingCall.userId,
      signal_type: 'call-end',
      signal_data: {},
    }]);

    setIncomingCall(null);
  };

  const handleEndCall = () => {
    setActiveCall(null);
  };

  const checkActiveGroupCall = async () => {
    if (!user) return;

    const { data: activeCall } = await supabase
      .from('group_calls')
      .select('id')
      .eq('is_active', true)
      .maybeSingle();

    if (activeCall) {
      // Check if there are any active participants
      const { data: activeParticipants } = await supabase
        .from('group_call_participants')
        .select('id')
        .eq('call_id', activeCall.id)
        .is('left_at', null);

      // If no active participants, end the call
      if (!activeParticipants || activeParticipants.length === 0) {
        await supabase
          .from('group_calls')
          .update({ is_active: false, ended_at: new Date().toISOString() })
          .eq('id', activeCall.id);
        return;
      }

      // Check if user is already a participant
      const { data: participant } = await supabase
        .from('group_call_participants')
        .select('id')
        .eq('call_id', activeCall.id)
        .eq('user_id', user.id)
        .is('left_at', null)
        .maybeSingle();

      if (participant) {
        setGroupCallId(activeCall.id);
      }
    }
  };

  const subscribeToGroupCalls = () => {
    if (!user) return;

    const channelName = `group-calls-global-${user.id}-${Date.now()}`;
    const channel = supabase
      .channel(channelName)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'group_calls',
        },
        (payload) => {
          console.log('Group call started:', payload);
          toast({
            title: 'Групповой звонок начался',
            description: 'В общем чате начался групповой звонок',
            action: (
              <Button
                size="sm"
                onClick={() => handleJoinGroupCall(payload.new.id)}
              >
                Присоединиться
              </Button>
            ),
          });
        }
      )
      .subscribe((status) => {
        console.log('Group calls subscription status:', status);
      });

    return () => {
      supabase.removeChannel(channel);
    };
  };

  const handleStartGroupCall = async () => {
    if (!user) return;

    try {
      // Check for existing active call
      const { data: existingCall } = await supabase
        .from('group_calls')
        .select('id')
        .eq('is_active', true)
        .maybeSingle();

      if (existingCall) {
        // Check if there are any active participants
        const { data: activeParticipants } = await supabase
          .from('group_call_participants')
          .select('id')
          .eq('call_id', existingCall.id)
          .is('left_at', null);

        // If no active participants, end the stale call and create a new one
        if (!activeParticipants || activeParticipants.length === 0) {
          await supabase
            .from('group_calls')
            .update({ is_active: false, ended_at: new Date().toISOString() })
            .eq('id', existingCall.id);
        } else {
          toast({
            title: 'Звонок уже идет',
            description: 'В общем чате уже идет групповой звонок',
            variant: 'destructive',
          });
          return;
        }
      }

      const { data: newCall, error } = await supabase
        .from('group_calls')
        .insert({
          created_by: user.id,
        })
        .select()
        .single();

      if (error) throw error;

      setGroupCallId(newCall.id);
      toast({
        title: 'Групповой звонок начат',
        description: 'Другие пользователи могут присоединиться',
      });
    } catch (error) {
      console.error('Error starting group call:', error);
      toast({
        title: 'Ошибка',
        description: 'Не удалось начать групповой звонок',
        variant: 'destructive',
      });
    }
  };

  const handleJoinGroupCall = async (callId: string) => {
    setGroupCallId(callId);
  };

  const handleLeaveGroupCall = async () => {
    if (!groupCallId || !user) return;

    try {
      // Mark user as left
      await supabase
        .from('group_call_participants')
        .update({ left_at: new Date().toISOString() })
        .eq('call_id', groupCallId)
        .eq('user_id', user.id);

      // Check if any participants remain
      const { data: remainingParticipants } = await supabase
        .from('group_call_participants')
        .select('id')
        .eq('call_id', groupCallId)
        .is('left_at', null);

      // If no participants remain, end the call
      if (!remainingParticipants || remainingParticipants.length === 0) {
        await supabase
          .from('group_calls')
          .update({ is_active: false, ended_at: new Date().toISOString() })
          .eq('id', groupCallId);
      }

      setGroupCallId(null);
    } catch (error) {
      console.error('Error leaving group call:', error);
      setGroupCallId(null);
    }
  };

  if (!user) return null;

  const chatContent = (
    <>
      <div className="flex h-[calc(100vh-180px)] gap-0">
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
          <ScrollArea className="h-[calc(100vh-320px)]">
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
          <div className="bg-background border-b p-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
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
            <div className="flex items-center gap-2">
              {selectedUser && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleStartCall}
                  className="gap-2"
                  disabled={!!groupCallId}
                >
                  <Phone className="w-4 h-4" />
                  Позвонить
                </Button>
              )}
              {!selectedUser && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleStartGroupCall}
                  className="gap-2"
                  disabled={true}
                >
                  <Users className="w-4 h-4" />
                  Групповой звонок
                </Button>
              )}
              <Button
              variant="ghost"
              size="sm"
              onClick={async () => {
                if (notificationsEnabled) {
                  toast({
                    title: 'Уведомления',
                    description: 'Уведомления уже включены',
                  });
                } else {
                  const granted = await requestNotificationPermission();
                  setNotificationsEnabled(granted);
                  if (granted) {
                    toast({
                      title: 'Уведомления включены',
                      description: 'Вы будете получать уведомления о новых сообщениях',
                    });
                  } else {
                    toast({
                      title: 'Уведомления отклонены',
                      description: 'Разрешите уведомления в настройках браузера',
                      variant: 'destructive',
                    });
                  }
                }
              }}
              title={notificationsEnabled ? 'Уведомления включены' : 'Включить уведомления'}
            >
              {notificationsEnabled ? (
                <Bell className="w-4 h-4 text-primary" />
              ) : (
                <BellOff className="w-4 h-4" />
              )}
            </Button>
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

      {/* Active Call */}
      {!groupCallId && activeCall && (
        <VoiceCall
          currentUserId={user.id}
          targetUserId={activeCall.userId}
          targetUsername={activeCall.username}
          onCallEnd={handleEndCall}
          isIncoming={activeCall.isIncoming}
        />
      )}

      {/* Incoming Call Dialog */}
      {!groupCallId && (
        <IncomingCallDialog
          open={!!incomingCall}
          callerUsername={incomingCall?.username || ''}
          onAccept={handleAcceptCall}
          onReject={handleRejectCall}
        />
      )}

      {/* Group Call */}
      {groupCallId && (
        <GroupCall
          callId={groupCallId}
          currentUserId={user.id}
          currentUsername={username}
          onCallEnd={handleLeaveGroupCall}
        />
      )}
    </>
  );

  return noLayout ? chatContent : (
    <UserLayout username={username}>
      {chatContent}
    </UserLayout>
  );
};

export default Chat;