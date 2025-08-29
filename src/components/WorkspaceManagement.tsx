import { useState, useEffect } from 'react';
import { useWorkspace, Workspace } from '@/hooks/useWorkspace';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { 
  Dialog, 
  DialogContent, 
  DialogDescription, 
  DialogHeader, 
  DialogTitle, 
  DialogTrigger 
} from '@/components/ui/dialog';
import { 
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { 
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Users, UserPlus, Trash2, Settings, Crown } from 'lucide-react';

interface WorkspaceMember {
  id: string;
  user_id: string;
  role: 'admin' | 'user';
  joined_at: string;
  profiles: {
    username: string;
    full_name: string;
  };
}

export const WorkspaceManagement = () => {
  const { currentWorkspace, isWorkspaceAdmin } = useWorkspace();
  const { toast } = useToast();
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'admin' | 'user'>('user');
  const [isInviteDialogOpen, setIsInviteDialogOpen] = useState(false);
  const [isInviting, setIsInviting] = useState(false);

  useEffect(() => {
    if (currentWorkspace) {
      fetchWorkspaceMembers();
    }
  }, [currentWorkspace]);

  const fetchWorkspaceMembers = async () => {
    if (!currentWorkspace) return;

    try {
      // First get workspace members
      const { data: membersData, error } = await supabase
        .from('workspace_members')
        .select('id, user_id, role, joined_at')
        .eq('workspace_id', currentWorkspace.id)
        .order('joined_at', { ascending: true });

      if (error) {
        console.error('Error fetching workspace members:', error);
        return;
      }

      // Then get profile data for each member
      const membersWithProfiles = await Promise.all(
        (membersData || []).map(async (member) => {
          const { data: profile } = await supabase
            .from('profiles')
            .select('username, full_name')
            .eq('user_id', member.user_id)
            .single();

          return {
            ...member,
            profiles: profile || { username: '', full_name: '' }
          };
        })
      );

      setMembers(membersWithProfiles);
    } catch (error) {
      console.error('Error fetching workspace members:', error);
    } finally {
      setLoading(false);
    }
  };

  const handleInviteUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentWorkspace || !inviteEmail.trim()) return;

    setIsInviting(true);
    try {
      // First check if user exists by email/username
      const { data: profiles, error: profileError } = await supabase
        .from('profiles')
        .select('user_id, username, full_name')
        .or(`username.eq.${inviteEmail},full_name.ilike.%${inviteEmail}%`);

      if (profileError || !profiles || profiles.length === 0) {
        toast({
          title: "Пользователь не найден",
          description: "Пользователь с таким именем или email не найден",
          variant: "destructive",
        });
        return;
      }

      if (profiles.length > 1) {
        toast({
          title: "Неоднозначный запрос",
          description: "Найдено несколько пользователей. Уточните запрос",
          variant: "destructive",
        });
        return;
      }

      const userProfile = profiles[0];

      // Check if user is already in workspace
      const existingMember = members.find(m => m.user_id === userProfile.user_id);
      if (existingMember) {
        toast({
          title: "Пользователь уже в рабочем пространстве",
          description: "Этот пользователь уже является участником рабочего пространства",
          variant: "destructive",
        });
        return;
      }

      // Add user to workspace
      const { error } = await supabase
        .from('workspace_members')
        .insert({
          workspace_id: currentWorkspace.id,
          user_id: userProfile.user_id,
          role: inviteRole
        });

      if (error) {
        console.error('Error inviting user:', error);
        toast({
          title: "Ошибка приглашения",
          description: "Не удалось пригласить пользователя",
          variant: "destructive",
        });
        return;
      }

      toast({
        title: "Пользователь приглашен",
        description: `${userProfile.username || userProfile.full_name} добавлен в рабочее пространство`,
      });

      setIsInviteDialogOpen(false);
      setInviteEmail('');
      setInviteRole('user');
      fetchWorkspaceMembers();
    } catch (error) {
      console.error('Error inviting user:', error);
      toast({
        title: "Ошибка",
        description: "Произошла ошибка при приглашении пользователя",
        variant: "destructive",
      });
    } finally {
      setIsInviting(false);
    }
  };

  const handleRoleChange = async (memberId: string, newRole: 'admin' | 'user') => {
    if (!currentWorkspace) return;

    try {
      const { error } = await supabase
        .from('workspace_members')
        .update({ role: newRole })
        .eq('id', memberId);

      if (error) {
        console.error('Error updating role:', error);
        toast({
          title: "Ошибка",
          description: "Не удалось изменить роль пользователя",
          variant: "destructive",
        });
        return;
      }

      toast({
        title: "Роль изменена",
        description: `Роль пользователя изменена на ${newRole === 'admin' ? 'Администратор' : 'Пользователь'}`,
      });

      fetchWorkspaceMembers();
    } catch (error) {
      console.error('Error updating role:', error);
      toast({
        title: "Ошибка",
        description: "Произошла ошибка при изменении роли",
        variant: "destructive",
      });
    }
  };

  const handleRemoveMember = async (memberId: string) => {
    if (!currentWorkspace) return;

    try {
      const { error } = await supabase
        .from('workspace_members')
        .delete()
        .eq('id', memberId);

      if (error) {
        console.error('Error removing member:', error);
        toast({
          title: "Ошибка",
          description: "Не удалось удалить участника",
          variant: "destructive",
        });
        return;
      }

      toast({
        title: "Участник удален",
        description: "Участник удален из рабочего пространства",
      });

      fetchWorkspaceMembers();
    } catch (error) {
      console.error('Error removing member:', error);
      toast({
        title: "Ошибка",
        description: "Произошла ошибка при удалении участника",
        variant: "destructive",
      });
    }
  };

  if (!currentWorkspace) {
    return (
      <Card>
        <CardContent className="text-center py-12">
          <p className="text-muted-foreground">Выберите рабочее пространство</p>
        </CardContent>
      </Card>
    );
  }

  if (!isWorkspaceAdmin()) {
    return (
      <Card>
        <CardContent className="text-center py-12">
          <p className="text-muted-foreground">У вас нет прав для управления этим рабочим пространством</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Users className="w-5 h-5" />
                Участники рабочего пространства
              </CardTitle>
              <CardDescription>
                Управление участниками в {currentWorkspace.name}
              </CardDescription>
            </div>
            <Dialog open={isInviteDialogOpen} onOpenChange={setIsInviteDialogOpen}>
              <DialogTrigger asChild>
                <Button>
                  <UserPlus className="w-4 h-4 mr-2" />
                  Пригласить
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Пригласить пользователя</DialogTitle>
                  <DialogDescription>
                    Пригласите пользователя в рабочее пространство {currentWorkspace.name}
                  </DialogDescription>
                </DialogHeader>
                <form onSubmit={handleInviteUser} className="space-y-4">
                  <div>
                    <Label htmlFor="invite-email">Имя пользователя или email</Label>
                    <Input
                      id="invite-email"
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      placeholder="Введите имя пользователя"
                      required
                    />
                  </div>
                  <div>
                    <Label htmlFor="invite-role">Роль</Label>
                    <Select value={inviteRole} onValueChange={(value: 'admin' | 'user') => setInviteRole(value)}>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="user">Пользователь</SelectItem>
                        <SelectItem value="admin">Администратор</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setIsInviteDialogOpen(false)}
                    >
                      Отмена
                    </Button>
                    <Button type="submit" disabled={isInviting}>
                      {isInviting ? 'Приглашаю...' : 'Пригласить'}
                    </Button>
                  </div>
                </form>
              </DialogContent>
            </Dialog>
          </div>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="text-center py-8">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary mx-auto mb-4"></div>
              <p className="text-muted-foreground">Загрузка участников...</p>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Пользователь</TableHead>
                  <TableHead>Роль</TableHead>
                  <TableHead>Дата присоединения</TableHead>
                  <TableHead>Действия</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {members.map((member) => (
                  <TableRow key={member.id}>
                    <TableCell>
                      <div>
                        <div className="font-medium flex items-center gap-2">
                          {member.profiles?.username || member.profiles?.full_name || 'Неизвестно'}
                          {member.role === 'admin' && <Crown className="w-4 h-4 text-yellow-500" />}
                        </div>
                        <div className="text-sm text-muted-foreground">
                          {member.profiles?.full_name}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant={member.role === 'admin' ? 'default' : 'secondary'}>
                        {member.role === 'admin' ? 'Администратор' : 'Пользователь'}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {new Date(member.joined_at).toLocaleDateString('ru-RU')}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Select
                          value={member.role}
                          onValueChange={(value: 'admin' | 'user') => handleRoleChange(member.id, value)}
                        >
                          <SelectTrigger className="w-[130px]">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="user">Пользователь</SelectItem>
                            <SelectItem value="admin">Администратор</SelectItem>
                          </SelectContent>
                        </Select>
                        <AlertDialog>
                          <AlertDialogTrigger asChild>
                            <Button variant="outline" size="sm">
                              <Trash2 className="w-4 h-4" />
                            </Button>
                          </AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>Удалить участника?</AlertDialogTitle>
                              <AlertDialogDescription>
                                Вы уверены, что хотите удалить {member.profiles?.username || member.profiles?.full_name} из рабочего пространства?
                                Это действие нельзя отменить.
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel>Отмена</AlertDialogCancel>
                              <AlertDialogAction onClick={() => handleRemoveMember(member.id)}>
                                Удалить
                              </AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
};