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
  const [availableUsers, setAvailableUsers] = useState<{id: string, username: string, full_name: string}[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedUserId, setSelectedUserId] = useState('');
  const [inviteRole, setInviteRole] = useState<'admin' | 'user'>('user');
  const [isInviteDialogOpen, setIsInviteDialogOpen] = useState(false);
  const [isInviting, setIsInviting] = useState(false);

  useEffect(() => {
    console.log('WorkspaceManagement: currentWorkspace changed to:', currentWorkspace?.name);
    if (currentWorkspace) {
      console.log('WorkspaceManagement: Fetching members and available users for workspace:', currentWorkspace.id);
      fetchWorkspaceMembers();
      fetchAvailableUsers();
    }
  }, [currentWorkspace]);

  const fetchAvailableUsers = async () => {
    if (!currentWorkspace) return;

    console.log('fetchAvailableUsers: Fetching available users for workspace:', currentWorkspace.id);

    try {
      // Get all registered users
      const { data: allUsers, error: usersError } = await supabase
        .from('profiles')
        .select('user_id, username, full_name');

      if (usersError) {
        console.error('Error fetching users:', usersError);
        return;
      }

      console.log('fetchAvailableUsers: Found', allUsers?.length || 0, 'total users');

      // Get current workspace members
      const { data: currentMembers, error: membersError } = await supabase
        .from('workspace_members')
        .select('user_id')
        .eq('workspace_id', currentWorkspace.id);

      if (membersError) {
        console.error('Error fetching current members:', membersError);
        return;
      }

      console.log('fetchAvailableUsers: Found', currentMembers?.length || 0, 'current members');

      // Filter out users who are already members
      const memberIds = new Set(currentMembers?.map(m => m.user_id) || []);
      const availableUsers = (allUsers || [])
        .filter(user => !memberIds.has(user.user_id))
        .map(user => ({
          id: user.user_id,
          username: user.username,
          full_name: user.full_name
        }));

      console.log('fetchAvailableUsers: Found', availableUsers.length, 'available users');
      setAvailableUsers(availableUsers);
    } catch (error) {
      console.error('Error fetching available users:', error);
    }
  };

  const fetchWorkspaceMembers = async () => {
    if (!currentWorkspace) return;

    console.log('fetchWorkspaceMembers: Fetching members for workspace:', currentWorkspace.id);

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

      console.log('fetchWorkspaceMembers: Found', membersData?.length || 0, 'members');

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
    if (!currentWorkspace || !selectedUserId) return;

    setIsInviting(true);
    try {
      // Find the selected user
      const selectedUser = availableUsers.find(u => u.id === selectedUserId);
      if (!selectedUser) return;

      // Add user to workspace
      const { error } = await supabase
        .from('workspace_members')
        .insert({
          workspace_id: currentWorkspace.id,
          user_id: selectedUserId,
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
        description: `${selectedUser.username || selectedUser.full_name} добавлен в рабочее пространство`,
      });

      setIsInviteDialogOpen(false);
      setSelectedUserId('');
      setInviteRole('user');
      fetchWorkspaceMembers();
      fetchAvailableUsers(); // Refresh available users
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
                    <Label htmlFor="select-user">Выберите пользователя</Label>
                    <Select value={selectedUserId} onValueChange={setSelectedUserId}>
                      <SelectTrigger>
                        <SelectValue placeholder="Выберите пользователя для приглашения" />
                      </SelectTrigger>
                      <SelectContent>
                        {availableUsers.map((user) => (
                          <SelectItem key={user.id} value={user.id}>
                            {user.username || user.full_name || 'Неизвестно'}
                            {user.full_name && user.username && (
                              <span className="text-muted-foreground ml-2">({user.full_name})</span>
                            )}
                          </SelectItem>
                        ))}
                        {availableUsers.length === 0 && (
                          <SelectItem value="" disabled>
                            Нет доступных пользователей
                          </SelectItem>
                        )}
                      </SelectContent>
                    </Select>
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
                    <Button type="submit" disabled={isInviting || !selectedUserId}>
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