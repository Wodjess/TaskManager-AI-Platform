import { useState, useEffect } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { ScrollArea } from '@/components/ui/scroll-area';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { ArrowLeft, Loader2 } from 'lucide-react';

interface User {
  id: string;
  username: string;
  full_name: string;
}

interface Message {
  role: 'user' | 'assistant';
  content: string;
}

export const UserCommitsAnalysis = () => {
  const [users, setUsers] = useState<User[]>([]);
  const [selectedUser, setSelectedUser] = useState<User | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const { toast } = useToast();

  useEffect(() => {
    fetchUsers();
  }, []);

  const fetchUsers = async () => {
    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('user_id, username, full_name')
        .order('username');

      if (error) throw error;

      setUsers(data.map(profile => ({
        id: profile.user_id,
        username: profile.username || 'Unknown',
        full_name: profile.full_name || 'Unknown',
      })));
    } catch (error) {
      console.error('Error fetching users:', error);
      toast({
        variant: 'destructive',
        title: 'Ошибка',
        description: 'Не удалось загрузить пользователей',
      });
    }
  };

  const analyzeUserCommits = async (user: User) => {
    setSelectedUser(user);
    setMessages([]);
    setIsLoading(true);

    try {
      const { data, error } = await supabase.functions.invoke('analyze-user-commits', {
        body: { username: user.username },
      });

      if (error) throw error;

      if (data.error) {
        toast({
          variant: 'destructive',
          title: 'Ошибка',
          description: data.error,
        });
        return;
      }

      setMessages([
        {
          role: 'user',
          content: `Проанализировать коммиты пользователя ${user.username} за сегодня`,
        },
        {
          role: 'assistant',
          content: data.analysis,
        },
      ]);
    } catch (error) {
      console.error('Error analyzing commits:', error);
      toast({
        variant: 'destructive',
        title: 'Ошибка',
        description: 'Не удалось проанализировать коммиты',
      });
    } finally {
      setIsLoading(false);
    }
  };

  if (selectedUser) {
    return (
      <Card>
        <CardHeader>
          <div className="flex items-center gap-4">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setSelectedUser(null);
                setMessages([]);
              }}
            >
              <ArrowLeft className="w-4 h-4 mr-2" />
              Назад
            </Button>
            <div>
              <CardTitle>Анализ коммитов: {selectedUser.username}</CardTitle>
              <CardDescription>{selectedUser.full_name}</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <ScrollArea className="h-[600px] pr-4">
            {isLoading ? (
              <div className="flex items-center justify-center py-12">
                <Loader2 className="w-8 h-8 animate-spin text-primary" />
                <p className="ml-4 text-muted-foreground">Анализирую коммиты...</p>
              </div>
            ) : (
              <div className="space-y-4">
                {messages.map((message, index) => (
                  <div
                    key={index}
                    className={`p-4 rounded-lg ${
                      message.role === 'user'
                        ? 'bg-primary/10 ml-12'
                        : 'bg-muted mr-12'
                    }`}
                  >
                    <div className="font-semibold mb-2">
                      {message.role === 'user' ? 'Запрос' : 'GPT-5 Анализ'}
                    </div>
                    <div className="whitespace-pre-wrap">{message.content}</div>
                  </div>
                ))}
              </div>
            )}
          </ScrollArea>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Что сделали?</CardTitle>
        <CardDescription>
          Выберите пользователя для анализа его коммитов за сегодня
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {users.map((user) => (
            <Card
              key={user.id}
              className="cursor-pointer hover:shadow-lg transition-shadow"
              onClick={() => analyzeUserCommits(user)}
            >
              <CardContent className="flex items-center gap-4 pt-6">
                <Avatar>
                  <AvatarFallback>
                    {user.username.substring(0, 2).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                <div className="flex-1">
                  <div className="font-semibold">{user.username}</div>
                  <div className="text-sm text-muted-foreground">
                    {user.full_name}
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </CardContent>
    </Card>
  );
};
