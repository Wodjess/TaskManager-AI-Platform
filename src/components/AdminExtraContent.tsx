import { useState, useEffect } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { api } from '@/integrations/api/client';
import { useToast } from '@/hooks/use-toast';
import { Users, UserCog, Shield, Edit, Trash2, Key, UserPlus, Mail, ChevronDown } from 'lucide-react';
import { VerificationReview } from '@/components/VerificationReview';
import { DailySummary } from '@/components/DailySummary';
import { AIWriterTab } from '@/components/AIWriterTab';
import { AutoTimeTab } from '@/components/AutoTimeTab';
import { ModelsTab } from '@/components/ModelsTab';

interface User {
  id: string;
  username: string;
  full_name: string;
  email: string;
  role: 'admin' | 'user';
  job_title: string | null;
}

interface Workspace {
  id: string;
  name: string;
}

interface AdminExtraContentProps {
  currentWorkspaceId: string;
}

const AdminExtraContent = ({ currentWorkspaceId }: AdminExtraContentProps) => {
  const { toast } = useToast();

  const [users, setUsers] = useState<User[]>([]);
  const [currentWorkspace, setCurrentWorkspace] = useState<Workspace | null>(null);
  const [isUsersTableOpen, setIsUsersTableOpen] = useState(true);
  const [isLoading, setIsLoading] = useState(false);

  // User management dialogs
  const [deleteDialogUser, setDeleteDialogUser] = useState<User | null>(null);
  const [passwordDialogUser, setPasswordDialogUser] = useState<User | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [editUsernameDialogUser, setEditUsernameDialogUser] = useState<User | null>(null);
  const [newUsername, setNewUsername] = useState('');
  const [editJobTitleDialogUser, setEditJobTitleDialogUser] = useState<User | null>(null);
  const [newJobTitle, setNewJobTitle] = useState('');
  
  // Invitation state
  const [isInviteDialogOpen, setIsInviteDialogOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');

  useEffect(() => {
    const loadData = async () => {
      if (currentWorkspaceId) {
        await fetchWorkspaceAndUsers(currentWorkspaceId);
      }
    };
    loadData();
  }, [currentWorkspaceId]);

  const fetchWorkspaceAndUsers = async (workspaceId: string) => {
    try {
      const workspaces = await api.get<Workspace[]>('/workspaces');
      const workspace = workspaces.find(w => w.id === workspaceId);
      if (workspace) {
        setCurrentWorkspace(workspace);
      }
      await fetchUsers(workspaceId);
    } catch (error) {
      console.error('Error fetching workspace:', error);
    }
  };

  const fetchUsers = async (workspaceId: string) => {
    try {
      const members = await api.get<{ user_id: string; role: string }[]>(
        `/workspaces/${workspaceId}/members`
      );

      if (!members || members.length === 0) {
        setUsers([]);
        return;
      }

      const profiles = await api.get<{ user_id: string; username?: string; full_name?: string; job_title?: string }[]>(
        `/profiles/workspace/${workspaceId}`
      );

      const usersData = members.map((member) => {
        const profile = profiles?.find(p => p.user_id === member.user_id);
        return {
          id: member.user_id,
          username: profile?.username || 'Unknown',
          full_name: profile?.full_name || 'Unknown',
          email: 'Hidden',
          role: member.role as 'admin' | 'user',
          job_title: profile?.job_title || null,
        };
      });

      setUsers(usersData);
    } catch (error) {
      console.error('Error fetching users:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось загрузить пользователей",
      });
    }
  };

  const handleRoleChange = async (userId: string, newRole: 'admin' | 'user') => {
    if (!currentWorkspace) return;
    
    try {
      await api.patch(`/workspaces/${currentWorkspace.id}/members/${userId}`, {
        role: newRole,
      });

      toast({
        title: "Роль изменена",
        description: `Роль пользователя успешно изменена на ${
          newRole === 'admin' ? 'администратора' : 'пользователя'
        }`,
      });

      fetchUsers(currentWorkspace.id);
    } catch (error) {
      console.error('Error updating user role:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось изменить роль пользователя",
      });
    }
  };

  const handleDeleteUser = async () => {
    if (!deleteDialogUser || !currentWorkspace) return;
    
    setIsLoading(true);
    try {
      await api.post('/edge/delete-user', {
        userId: deleteDialogUser.id,
        workspaceId: currentWorkspace.id,
      });

      toast({
        title: "Пользователь удален",
        description: "Пользователь и все его данные успешно удалены",
      });

      setDeleteDialogUser(null);
      fetchUsers(currentWorkspace.id);
    } catch (error) {
      console.error('Error deleting user:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось удалить пользователя",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleChangePassword = async () => {
    if (!passwordDialogUser || !newPassword) return;
    
    setIsLoading(true);
    try {
      await api.post('/edge/change-user-password', {
        userId: passwordDialogUser.id,
        newPassword,
      });

      toast({
        title: "Пароль изменен",
        description: "Пароль пользователя успешно изменен",
      });

      setPasswordDialogUser(null);
      setNewPassword('');
    } catch (error) {
      console.error('Error changing password:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось изменить пароль",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleChangeUsername = async () => {
    if (!editUsernameDialogUser || !newUsername.trim()) return;
    
    if (newUsername.trim() === editUsernameDialogUser.username) {
      setEditUsernameDialogUser(null);
      setNewUsername('');
      return;
    }
    
    setIsLoading(true);
    try {
      await api.patch(`/profiles/${editUsernameDialogUser.id}`, { username: newUsername.trim() });

      toast({
        title: "Никнейм изменен",
        description: `Никнейм успешно изменен на "${newUsername}"`,
      });

      setEditUsernameDialogUser(null);
      setNewUsername('');
      if (currentWorkspace) {
        await fetchUsers(currentWorkspace.id);
      }
    } catch (error) {
      console.error('Error changing username:', error);
      const message = error instanceof Error ? error.message : '';
      if (message.includes('unique') || message.includes('duplicate')) {
        toast({
          variant: "destructive",
          title: "Ошибка",
          description: "Этот ник уже занят",
        });
        return;
      }
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось изменить никнейм",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleChangeJobTitle = async () => {
    if (!editJobTitleDialogUser) return;
    
    setIsLoading(true);
    try {
      await api.patch(`/profiles/${editJobTitleDialogUser.id}`, { 
        job_title: newJobTitle.trim() || null 
      });

      toast({
        title: "Должность изменена",
        description: "Должность сотрудника успешно обновлена",
      });

      setEditJobTitleDialogUser(null);
      setNewJobTitle('');
      if (currentWorkspace) {
        await fetchUsers(currentWorkspace.id);
      }
    } catch (error) {
      console.error('Error changing job title:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось изменить должность",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleInviteUser = async () => {
    if (!currentWorkspace || !inviteEmail.trim()) return;
    
    setIsLoading(true);
    try {
      await api.post(`/workspaces/${currentWorkspace.id}/members/invite`, {
        email: inviteEmail.toLowerCase(),
        role: 'user',
      });

      toast({
        title: "Приглашение отправлено",
        description: `Приглашение для ${inviteEmail} создано. Пользователь может зарегистрироваться.`,
      });

      setIsInviteDialogOpen(false);
      setInviteEmail('');
    } catch (error) {
      console.error('Error inviting user:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось создать приглашение",
      });
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold">Дополнительно</h1>
        <p className="text-muted-foreground">
          {currentWorkspace ? `Workspace: ${currentWorkspace.name}` : 'Дополнительные настройки'}
        </p>
      </div>

      <Tabs defaultValue="users" className="w-full">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 mb-6">
          <TabsList className="grid grid-cols-3 lg:grid-cols-6 w-full lg:w-auto">
            <TabsTrigger value="users">Пользователи</TabsTrigger>
            <TabsTrigger value="verification">Проверка ТЗ</TabsTrigger>
            <TabsTrigger value="daily-summary">Итоги дня</TabsTrigger>
            <TabsTrigger value="ai-writer">AI Писатель</TabsTrigger>
            <TabsTrigger value="auto-time">Авто Время</TabsTrigger>
            <TabsTrigger value="models">Модели</TabsTrigger>
          </TabsList>

          <Dialog open={isInviteDialogOpen} onOpenChange={setIsInviteDialogOpen}>
            <DialogTrigger asChild>
              <Button variant="outline">
                <UserPlus className="w-4 h-4 mr-2" />
                Пригласить
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Пригласить исполнителя</DialogTitle>
                <DialogDescription>
                  Введите email пользователя для приглашения в workspace "{currentWorkspace?.name}"
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="inviteEmail">Email</Label>
                  <Input
                    id="inviteEmail"
                    type="email"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder="example@mail.com"
                    required
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <Button 
                    variant="outline" 
                    onClick={() => {
                      setIsInviteDialogOpen(false);
                      setInviteEmail('');
                    }}
                    disabled={isLoading}
                  >
                    Отмена
                  </Button>
                  <Button 
                    onClick={handleInviteUser}
                    disabled={isLoading || !inviteEmail.trim()}
                  >
                    <Mail className="w-4 h-4 mr-2" />
                    {isLoading ? 'Отправка...' : 'Отправить приглашение'}
                  </Button>
                </div>
              </div>
            </DialogContent>
          </Dialog>
        </div>

        {/* Users Tab */}
        <TabsContent value="users" className="space-y-4">
          <Card>
            <Collapsible open={isUsersTableOpen} onOpenChange={setIsUsersTableOpen}>
              <CardHeader className="cursor-pointer" onClick={() => setIsUsersTableOpen(!isUsersTableOpen)}>
                <CollapsibleTrigger asChild>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Users className="w-5 h-5" />
                      <CardTitle>Пользователи</CardTitle>
                      <Badge variant="secondary">{users.length}</Badge>
                    </div>
                    <ChevronDown className={`w-5 h-5 transition-transform ${isUsersTableOpen ? 'rotate-180' : ''}`} />
                  </div>
                </CollapsibleTrigger>
                <CardDescription>Управление пользователями workspace</CardDescription>
              </CardHeader>
              <CollapsibleContent>
                <CardContent>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Никнейм</TableHead>
                        <TableHead>Полное имя</TableHead>
                        <TableHead>Должность</TableHead>
                        <TableHead>Роль</TableHead>
                        <TableHead className="text-right">Действия</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {users.map((u) => (
                        <TableRow key={u.id}>
                          <TableCell className="font-medium">{u.username}</TableCell>
                          <TableCell>{u.full_name}</TableCell>
                          <TableCell>
                            <div className="flex items-center gap-1">
                              <span className="text-muted-foreground">
                                {u.job_title || '—'}
                              </span>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-6 w-6"
                                onClick={() => {
                                  setEditJobTitleDialogUser(u);
                                  setNewJobTitle(u.job_title || '');
                                }}
                                title="Изменить должность"
                              >
                                <Edit className="w-3 h-3" />
                              </Button>
                            </div>
                          </TableCell>
                          <TableCell>
                            <Select
                              value={u.role}
                              onValueChange={(value: 'admin' | 'user') => handleRoleChange(u.id, value)}
                            >
                              <SelectTrigger className="w-[140px]">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="admin">
                                  <div className="flex items-center gap-2">
                                    <Shield className="w-4 h-4" />
                                    Администратор
                                  </div>
                                </SelectItem>
                                <SelectItem value="user">
                                  <div className="flex items-center gap-2">
                                    <UserCog className="w-4 h-4" />
                                    Пользователь
                                  </div>
                                </SelectItem>
                              </SelectContent>
                            </Select>
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="flex items-center justify-end gap-2">
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => {
                                  setEditUsernameDialogUser(u);
                                  setNewUsername(u.username);
                                }}
                                title="Изменить никнейм"
                              >
                                <Edit className="w-4 h-4" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => setPasswordDialogUser(u)}
                                title="Сменить пароль"
                              >
                                <Key className="w-4 h-4" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => setDeleteDialogUser(u)}
                                className="text-destructive hover:text-destructive"
                                title="Удалить пользователя"
                              >
                                <Trash2 className="w-4 h-4" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </CardContent>
              </CollapsibleContent>
            </Collapsible>
          </Card>
        </TabsContent>

        {/* Verification Tab */}
        <TabsContent value="verification">
          <VerificationReview />
        </TabsContent>

        {/* Daily Summary Tab */}
        <TabsContent value="daily-summary">
          <DailySummary />
        </TabsContent>

        {/* AI Writer Tab */}
        <TabsContent value="ai-writer">
          <AIWriterTab />
        </TabsContent>

        {/* Auto Time Tab */}
        <TabsContent value="auto-time">
          <AutoTimeTab />
        </TabsContent>

        {/* Models Tab */}
        <TabsContent value="models">
          <ModelsTab />
        </TabsContent>
      </Tabs>

      {/* Delete User Dialog */}
      <Dialog open={!!deleteDialogUser} onOpenChange={(open) => !open && setDeleteDialogUser(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Удалить пользователя?</DialogTitle>
            <DialogDescription>
              Вы уверены, что хотите удалить пользователя "{deleteDialogUser?.username}"? 
              Это действие необратимо. Все данные пользователя будут удалены.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setDeleteDialogUser(null)} disabled={isLoading}>
              Отмена
            </Button>
            <Button variant="destructive" onClick={handleDeleteUser} disabled={isLoading}>
              {isLoading ? 'Удаление...' : 'Удалить'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Change Password Dialog */}
      <Dialog open={!!passwordDialogUser} onOpenChange={(open) => !open && setPasswordDialogUser(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Сменить пароль</DialogTitle>
            <DialogDescription>
              Введите новый пароль для пользователя "{passwordDialogUser?.username}"
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="newPassword">Новый пароль</Label>
              <Input
                id="newPassword"
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Введите новый пароль"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => { setPasswordDialogUser(null); setNewPassword(''); }} disabled={isLoading}>
                Отмена
              </Button>
              <Button onClick={handleChangePassword} disabled={isLoading || !newPassword}>
                {isLoading ? 'Сохранение...' : 'Сохранить'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Change Username Dialog */}
      <Dialog open={!!editUsernameDialogUser} onOpenChange={(open) => !open && setEditUsernameDialogUser(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Изменить никнейм</DialogTitle>
            <DialogDescription>
              Введите новый никнейм для пользователя "{editUsernameDialogUser?.username}"
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="newUsername">Новый никнейм</Label>
              <Input
                id="newUsername"
                type="text"
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder="Введите новый никнейм"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => { setEditUsernameDialogUser(null); setNewUsername(''); }} disabled={isLoading}>
                Отмена
              </Button>
              <Button onClick={handleChangeUsername} disabled={isLoading || !newUsername.trim()}>
                {isLoading ? 'Сохранение...' : 'Сохранить'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Change Job Title Dialog */}
      <Dialog open={!!editJobTitleDialogUser} onOpenChange={(open) => !open && setEditJobTitleDialogUser(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Изменить должность</DialogTitle>
            <DialogDescription>
              Введите должность для пользователя "{editJobTitleDialogUser?.username}"
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="jobTitle">Должность</Label>
              <Input
                id="jobTitle"
                value={newJobTitle}
                onChange={(e) => setNewJobTitle(e.target.value)}
                placeholder="Python Backend, Frontend, Marketing..."
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => { setEditJobTitleDialogUser(null); setNewJobTitle(''); }} disabled={isLoading}>
                Отмена
              </Button>
              <Button onClick={handleChangeJobTitle} disabled={isLoading}>
                {isLoading ? 'Сохранение...' : 'Сохранить'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default AdminExtraContent;
