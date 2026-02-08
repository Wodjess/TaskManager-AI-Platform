import { useState, useEffect } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from '@/components/ui/dialog';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/integrations/api/client';
import { useToast } from '@/hooks/use-toast';
import { Plus, Building2, Users, Key, Mail, Trash2, Edit, Shield, Settings, Loader2 } from 'lucide-react';
import { ModelsTab } from '@/components/ModelsTab';

interface Workspace {
  id: string;
  name: string;
  description: string | null;
  created_at: string;
  is_active: boolean;
  member_count?: number;
}

interface WorkspaceMember {
  id: string;
  user_id: string;
  role: string;
  created_at: string;
  profiles?: {
    user_id: string;
    username?: string;
    full_name?: string;
  } | null;
}

interface Invitation {
  id: string;
  email: string;
  workspace_id: string;
  role: string;
  created_at: string;
  expires_at: string | null;
  used_at: string | null;
  workspace?: {
    name: string;
  };
}

interface WorkspaceSecret {
  id: string;
  workspace_id: string;
  secret_key: string;
  created_at: string;
}

const SuperAdminPanel = () => {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [selectedWorkspace, setSelectedWorkspace] = useState<Workspace | null>(null);
  const [workspaceMembers, setWorkspaceMembers] = useState<WorkspaceMember[]>([]);
  const [workspaceSecrets, setWorkspaceSecrets] = useState<WorkspaceSecret[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  
  // Dialog states
  const [isCreateWorkspaceOpen, setIsCreateWorkspaceOpen] = useState(false);
  const [isInviteAdminOpen, setIsInviteAdminOpen] = useState(false);
  const [isManageSecretsOpen, setIsManageSecretsOpen] = useState(false);
  const [deleteUserDialog, setDeleteUserDialog] = useState<{ open: boolean; userId: string; username: string }>({ 
    open: false, 
    userId: '', 
    username: '' 
  });
  const [deleteWorkspaceDialog, setDeleteWorkspaceDialog] = useState<{ open: boolean; workspace: Workspace | null }>({
    open: false,
    workspace: null
  });
  const [isDeleting, setIsDeleting] = useState(false);
  
  // Form states
  const [newWorkspaceName, setNewWorkspaceName] = useState('');
  const [newWorkspaceDescription, setNewWorkspaceDescription] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteWorkspaceId, setInviteWorkspaceId] = useState('');
  const [inviteRole, setInviteRole] = useState<'admin' | 'user'>('admin');
  const [newSecretKey, setNewSecretKey] = useState('');
  const [newSecretValue, setNewSecretValue] = useState('');

  const { toast } = useToast();

  useEffect(() => {
    fetchWorkspaces();
    fetchInvitations();
  }, []);

  useEffect(() => {
    if (selectedWorkspace) {
      fetchWorkspaceMembers(selectedWorkspace.id);
      fetchWorkspaceSecrets(selectedWorkspace.id);
    }
  }, [selectedWorkspace]);

  const fetchWorkspaces = async () => {
    try {
      const data = await api.get<Workspace[]>('/admin/workspaces');
      setWorkspaces(data || []);
    } catch (error) {
      console.error('Error fetching workspaces:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось загрузить workspaces",
      });
    }
  };

  const fetchWorkspaceMembers = async (workspaceId: string) => {
    try {
      const members = await api.get<Array<{
        id: string;
        user_id: string;
        role: string;
        created_at: string;
      }>>(`/workspaces/${workspaceId}/members`);
      const profiles = await api.get<{ user_id: string; username?: string; full_name?: string }[]>(
        `/profiles/workspace/${workspaceId}`
      );

      const membersWithProfiles: WorkspaceMember[] = (members || []).map(member => {
        const profile = profiles?.find(p => p.user_id === member.user_id);
        return {
          ...member,
          profiles: profile ? {
            user_id: profile.user_id,
            username: profile.username,
            full_name: profile.full_name,
          } : null,
        };
       });

       // NOTE: typing guard only (no behavior change). Profiles fields may be null/undefined.
       setWorkspaceMembers(membersWithProfiles as unknown as WorkspaceMember[]);
     } catch (error) {
      console.error('Error fetching workspace members:', error);
    }
  };

  const fetchWorkspaceSecrets = async (workspaceId: string) => {
    try {
      const data = await api.get<WorkspaceSecret[]>(
        `/workspace-secrets?workspace_id=${workspaceId}`
      );
      setWorkspaceSecrets(data || []);
    } catch (error) {
      console.error('Error fetching workspace secrets:', error);
    }
  };

  const fetchInvitations = async () => {
    try {
      const data = await api.get<Invitation[]>('/admin/invitations');
      setInvitations(data || []);
    } catch (error) {
      console.error('Error fetching invitations:', error);
    }
  };

  const handleCreateWorkspace = async () => {
    if (!newWorkspaceName.trim()) return;
    setIsLoading(true);

    try {
      await api.post('/auth/workspaces', {
        name: newWorkspaceName.trim(),
        description: newWorkspaceDescription.trim() || null,
      });

      toast({
        title: "Workspace создан",
        description: `Workspace "${newWorkspaceName}" успешно создан`,
      });

      setNewWorkspaceName('');
      setNewWorkspaceDescription('');
      setIsCreateWorkspaceOpen(false);
      fetchWorkspaces();
    } catch (error) {
      console.error('Error creating workspace:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось создать workspace",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleInviteAdmin = async () => {
    if (!inviteEmail.trim() || !inviteWorkspaceId) return;
    setIsLoading(true);

    try {
      // Check if user can be invited (not already invited or registered anywhere)
      const result = await api.post<{ can_invite: boolean; reason?: string; workspace_name?: string }>(
        '/auth/invitations/check-user',
        { email: inviteEmail.toLowerCase().trim(), workspace_id: inviteWorkspaceId }
      );
      
      if (result && !result.can_invite) {
        const message = result.reason === 'already_invited'
          ? `Пользователь уже приглашён в workspace "${result.workspace_name}"`
          : `Пользователь уже зарегистрирован в workspace "${result.workspace_name}"`;
        
        toast({
          variant: "destructive",
          title: "Невозможно пригласить",
          description: message,
        });
        return;
      }

      await api.post('/auth/invitations/admin', {
        email: inviteEmail.toLowerCase().trim(),
        workspace_id: inviteWorkspaceId,
        role: inviteRole,
      });

      const roleLabel = inviteRole === 'admin' ? 'администратора' : 'исполнителя';
      toast({
        title: "Приглашение отправлено",
        description: `Приглашение для ${inviteEmail} (${roleLabel}) создано`,
      });

      setInviteEmail('');
      setInviteWorkspaceId('');
      setInviteRole('admin');
      setIsInviteAdminOpen(false);
      fetchInvitations();
    } catch (error) {
      console.error('Error inviting admin:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось создать приглашение",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleAddSecret = async () => {
    if (!selectedWorkspace || !newSecretKey.trim() || !newSecretValue.trim()) return;
    setIsLoading(true);

    try {
      await api.post('/workspace-secrets/upsert', {
        workspace_id: selectedWorkspace.id,
        secrets: [
          {
            secret_key: newSecretKey.trim(),
            value: newSecretValue.trim(),
          },
        ],
      });

      toast({
        title: "Секрет добавлен",
        description: `Секрет "${newSecretKey}" успешно сохранен`,
      });

      setNewSecretKey('');
      setNewSecretValue('');
      fetchWorkspaceSecrets(selectedWorkspace.id);
    } catch (error) {
      console.error('Error adding secret:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось добавить секрет",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleDeleteSecret = async (secretId: string) => {
    try {
      await api.delete(`/workspace-secrets/${secretId}`);

      toast({
        title: "Секрет удален",
      });

      if (selectedWorkspace) {
        fetchWorkspaceSecrets(selectedWorkspace.id);
      }
    } catch (error) {
      console.error('Error deleting secret:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось удалить секрет",
      });
    }
  };

  const handleDeleteInvitation = async (invitationId: string) => {
    try {
      await api.delete(`/admin/invitations/${invitationId}`);

      toast({
        title: "Приглашение удалено",
      });

      fetchInvitations();
    } catch (error) {
      console.error('Error deleting invitation:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось удалить приглашение",
      });
    }
  };

  const handleDeleteUser = async () => {
    if (!deleteUserDialog.userId) return;
    setIsDeleting(true);

    try {
      await api.post('/edge/delete-user', { userId: deleteUserDialog.userId });

      toast({
        title: "Пользователь удален",
        description: `Пользователь "${deleteUserDialog.username}" полностью удален из системы`,
      });

      setDeleteUserDialog({ open: false, userId: '', username: '' });
      
      // Refresh data
      if (selectedWorkspace) {
        fetchWorkspaceMembers(selectedWorkspace.id);
      }
      fetchWorkspaces();
    } catch (error) {
      console.error('Error deleting user:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: error instanceof Error ? error.message : "Не удалось удалить пользователя",
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const handleDeleteWorkspace = async () => {
    if (!deleteWorkspaceDialog.workspace) return;
    setIsDeleting(true);

    const workspaceId = deleteWorkspaceDialog.workspace.id;
    const workspaceName = deleteWorkspaceDialog.workspace.name;

    try {
      await api.delete(`/admin/workspaces/${workspaceId}`);

      toast({
        title: "Workspace удален",
        description: `Workspace "${workspaceName}" и все связанные данные удалены`,
      });

      setDeleteWorkspaceDialog({ open: false, workspace: null });
      setSelectedWorkspace(null);
      fetchWorkspaces();
    } catch (error) {
      console.error('Error deleting workspace:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: error instanceof Error ? error.message : "Не удалось удалить workspace",
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const getRoleBadgeVariant = (role: string) => {
    switch (role) {
      case 'admin':
        return 'default';
      case 'user':
        return 'secondary';
      default:
        return 'outline';
    }
  };

  const getRoleLabel = (role: string) => {
    switch (role) {
      case 'admin':
        return 'Администратор';
      case 'user':
        return 'Исполнитель';
      default:
        return role;
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold text-foreground">Super Admin Panel</h1>
          <p className="text-muted-foreground">Управление workspaces и глобальными настройками</p>
        </div>
        <Badge variant="destructive" className="flex items-center gap-1">
          <Shield className="w-3 h-3" />
          Super Admin
        </Badge>
      </div>

      <Tabs defaultValue="workspaces" className="space-y-4">
        <TabsList>
          <TabsTrigger value="workspaces" className="flex items-center gap-2">
            <Building2 className="w-4 h-4" />
            Workspaces
          </TabsTrigger>
          <TabsTrigger value="invitations" className="flex items-center gap-2">
            <Mail className="w-4 h-4" />
            Приглашения
          </TabsTrigger>
        </TabsList>

        <TabsContent value="workspaces" className="space-y-4">
          <div className="flex justify-between items-center">
            <h2 className="text-xl font-semibold">Все Workspaces</h2>
            <Dialog open={isCreateWorkspaceOpen} onOpenChange={setIsCreateWorkspaceOpen}>
              <DialogTrigger asChild>
                <Button>
                  <Plus className="w-4 h-4 mr-2" />
                  Создать Workspace
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Создать новый Workspace</DialogTitle>
                  <DialogDescription>
                    Workspace - это изолированное пространство для команды со своими задачами и настройками
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-4 py-4">
                  <div className="space-y-2">
                    <Label htmlFor="workspaceName">Название</Label>
                    <Input
                      id="workspaceName"
                      value={newWorkspaceName}
                      onChange={(e) => setNewWorkspaceName(e.target.value)}
                      placeholder="Название workspace"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="workspaceDescription">Описание</Label>
                    <Textarea
                      id="workspaceDescription"
                      value={newWorkspaceDescription}
                      onChange={(e) => setNewWorkspaceDescription(e.target.value)}
                      placeholder="Описание workspace (опционально)"
                    />
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <Button variant="outline" onClick={() => setIsCreateWorkspaceOpen(false)}>
                    Отмена
                  </Button>
                  <Button onClick={handleCreateWorkspace} disabled={isLoading || !newWorkspaceName.trim()}>
                    Создать
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>

          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {workspaces.map((workspace) => (
              <Card
                key={workspace.id}
                className={`cursor-pointer transition-colors hover:border-primary ${
                  selectedWorkspace?.id === workspace.id ? 'border-primary bg-muted/50' : ''
                }`}
                onClick={() => setSelectedWorkspace(workspace)}
              >
                <CardHeader className="pb-2">
                  <CardTitle className="flex items-center justify-between">
                    <span className="flex items-center gap-2">
                      <Building2 className="w-5 h-5" />
                      {workspace.name}
                    </span>
                    <div className="flex items-center gap-2">
                      {workspace.is_active ? (
                        <Badge variant="outline" className="text-green-500 border-green-500">Активен</Badge>
                      ) : (
                        <Badge variant="outline" className="text-red-500 border-red-500">Неактивен</Badge>
                      )}
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteWorkspaceDialog({ open: true, workspace });
                        }}
                      >
                        <Trash2 className="w-4 h-4 text-destructive" />
                      </Button>
                    </div>
                  </CardTitle>
                  <CardDescription>{workspace.description || 'Нет описания'}</CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="flex items-center gap-4 text-sm text-muted-foreground">
                    <span className="flex items-center gap-1">
                      <Users className="w-4 h-4" />
                      {workspace.member_count} участников
                    </span>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>

          {selectedWorkspace && (
            <Card className="mt-6">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      <Settings className="w-5 h-5" />
                      Настройки: {selectedWorkspace.name}
                    </CardTitle>
                    <CardDescription>Управление участниками и секретами workspace</CardDescription>
                  </div>
                  <Dialog open={isInviteAdminOpen} onOpenChange={setIsInviteAdminOpen}>
                    <DialogTrigger asChild>
                      <Button onClick={() => setInviteWorkspaceId(selectedWorkspace.id)}>
                        <Plus className="w-4 h-4 mr-2" />
                        Пригласить админа
                      </Button>
                    </DialogTrigger>
                    <DialogContent>
                      <DialogHeader>
                        <DialogTitle>Пригласить администратора</DialogTitle>
                        <DialogDescription>
                          Администратор workspace сможет создавать задачи и приглашать исполнителей
                        </DialogDescription>
                      </DialogHeader>
                      <div className="space-y-4 py-4">
                        <div className="space-y-2">
                          <Label htmlFor="inviteEmail">Email</Label>
                          <Input
                            id="inviteEmail"
                            type="email"
                            value={inviteEmail}
                            onChange={(e) => setInviteEmail(e.target.value)}
                            placeholder="admin@example.com"
                          />
                        </div>
                        <div className="space-y-2">
                          <Label>Workspace</Label>
                          <Select value={inviteWorkspaceId} onValueChange={setInviteWorkspaceId}>
                            <SelectTrigger>
                              <SelectValue placeholder="Выберите workspace" />
                            </SelectTrigger>
                            <SelectContent>
                              {workspaces.map((ws) => (
                                <SelectItem key={ws.id} value={ws.id}>
                                  {ws.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                      <div className="flex justify-end gap-2">
                        <Button variant="outline" onClick={() => setIsInviteAdminOpen(false)}>
                          Отмена
                        </Button>
                        <Button
                          onClick={handleInviteAdmin}
                          disabled={isLoading || !inviteEmail.trim() || !inviteWorkspaceId}
                        >
                          Пригласить
                        </Button>
                      </div>
                    </DialogContent>
                  </Dialog>
                </div>
              </CardHeader>
              <CardContent>
                <Tabs defaultValue="members" className="space-y-4">
                  <TabsList>
                    <TabsTrigger value="members" className="flex items-center gap-2">
                      <Users className="w-4 h-4" />
                      Участники
                    </TabsTrigger>
                    <TabsTrigger value="secrets" className="flex items-center gap-2">
                      <Key className="w-4 h-4" />
                      Секреты
                    </TabsTrigger>
                    <TabsTrigger value="models" className="flex items-center gap-2">
                      <Settings className="w-4 h-4" />
                      Модели
                    </TabsTrigger>
                  </TabsList>

                  <TabsContent value="members" className="space-y-6">
                    <div>
                      <h3 className="font-semibold mb-3 flex items-center gap-2">
                        <Users className="w-4 h-4" />
                        Участники ({workspaceMembers.length})
                      </h3>
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Пользователь</TableHead>
                            <TableHead>Роль</TableHead>
                            <TableHead>Добавлен</TableHead>
                            <TableHead className="w-[50px]"></TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {workspaceMembers.map((member) => (
                            <TableRow key={member.id}>
                              <TableCell>
                                <div>
                                  <div className="font-medium">{member.profiles?.username || 'Unknown'}</div>
                                  <div className="text-sm text-muted-foreground">
                                    {member.profiles?.full_name || ''}
                                  </div>
                                </div>
                              </TableCell>
                              <TableCell>
                                <Badge variant={getRoleBadgeVariant(member.role)}>
                                  {getRoleLabel(member.role)}
                                </Badge>
                              </TableCell>
                              <TableCell className="text-muted-foreground">
                                {new Date(member.created_at).toLocaleDateString('ru-RU')}
                              </TableCell>
                              <TableCell>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  onClick={() => setDeleteUserDialog({
                                    open: true,
                                    userId: member.user_id,
                                    username: member.profiles?.username || 'Unknown'
                                  })}
                                >
                                  <Trash2 className="w-4 h-4 text-destructive" />
                                </Button>
                              </TableCell>
                            </TableRow>
                          ))}
                          {workspaceMembers.length === 0 && (
                            <TableRow>
                              <TableCell colSpan={4} className="text-center text-muted-foreground">
                                Нет участников
                              </TableCell>
                            </TableRow>
                          )}
                        </TableBody>
                      </Table>
                    </div>
                  </TabsContent>

                  <TabsContent value="secrets" className="space-y-6">
                    <div>
                      <h3 className="font-semibold mb-3 flex items-center gap-2">
                        <Key className="w-4 h-4" />
                        API Ключи и секреты
                      </h3>
                      <div className="space-y-4">
                        <div className="flex gap-2">
                          <Select value={newSecretKey} onValueChange={setNewSecretKey}>
                            <SelectTrigger className="w-[200px]">
                              <SelectValue placeholder="Выберите ключ" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="GITLAB_TOKEN">GITLAB_TOKEN</SelectItem>
                              <SelectItem value="GITLAB_URL">GITLAB_URL</SelectItem>
                              <SelectItem value="GITHUB_TOKEN">GITHUB_TOKEN</SelectItem>
                              <SelectItem value="OPENAI_KEY">OPENAI_KEY</SelectItem>
                              <SelectItem value="DEEPSEEK_API_KEY">DEEPSEEK_API_KEY</SelectItem>
                              <SelectItem value="GOOGLE_API_KEY">GOOGLE_API_KEY</SelectItem>
                              <SelectItem value="GEMINI_API_KEY">GEMINI_API_KEY</SelectItem>
                              <SelectItem value="ANTHROPIC_API_KEY">ANTHROPIC_API_KEY</SelectItem>
                            </SelectContent>
                          </Select>
                          <Input
                            type="password"
                            value={newSecretValue}
                            onChange={(e) => setNewSecretValue(e.target.value)}
                            placeholder="Значение секрета"
                            className="flex-1"
                          />
                          <Button
                            onClick={handleAddSecret}
                            disabled={isLoading || !newSecretKey || !newSecretValue.trim()}
                          >
                            <Plus className="w-4 h-4" />
                          </Button>
                        </div>

                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Ключ</TableHead>
                              <TableHead>Добавлен</TableHead>
                              <TableHead className="w-[50px]"></TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {workspaceSecrets.map((secret) => (
                              <TableRow key={secret.id}>
                                <TableCell className="font-mono">{secret.secret_key}</TableCell>
                                <TableCell className="text-muted-foreground">
                                  {new Date(secret.created_at).toLocaleDateString('ru-RU')}
                                </TableCell>
                                <TableCell>
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    onClick={() => handleDeleteSecret(secret.id)}
                                  >
                                    <Trash2 className="w-4 h-4 text-destructive" />
                                  </Button>
                                </TableCell>
                              </TableRow>
                            ))}
                            {workspaceSecrets.length === 0 && (
                              <TableRow>
                                <TableCell colSpan={3} className="text-center text-muted-foreground">
                                  Нет добавленных секретов
                                </TableCell>
                              </TableRow>
                            )}
                          </TableBody>
                        </Table>
                      </div>
                    </div>
                  </TabsContent>

                  <TabsContent value="models" className="space-y-6">
                    <ModelsTab workspaceId={selectedWorkspace.id} />
                  </TabsContent>
                </Tabs>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="invitations" className="space-y-4">
          <div className="flex justify-between items-center">
            <h2 className="text-xl font-semibold">Все приглашения</h2>
            <Dialog open={isInviteAdminOpen} onOpenChange={setIsInviteAdminOpen}>
              <DialogTrigger asChild>
                <Button>
                  <Plus className="w-4 h-4 mr-2" />
                  Новое приглашение
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Пригласить пользователя</DialogTitle>
                  <DialogDescription>
                    {inviteRole === 'admin' 
                      ? 'Администратор workspace сможет создавать задачи и приглашать исполнителей'
                      : 'Исполнитель сможет выполнять назначенные задачи'}
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-4 py-4">
                  <div className="space-y-2">
                    <Label htmlFor="inviteEmail2">Email</Label>
                    <Input
                      id="inviteEmail2"
                      type="email"
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      placeholder="user@example.com"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>Workspace</Label>
                    <Select value={inviteWorkspaceId} onValueChange={setInviteWorkspaceId}>
                      <SelectTrigger>
                        <SelectValue placeholder="Выберите workspace" />
                      </SelectTrigger>
                      <SelectContent>
                        {workspaces.map((ws) => (
                          <SelectItem key={ws.id} value={ws.id}>
                            {ws.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label>Роль</Label>
                    <Select value={inviteRole} onValueChange={(value: 'admin' | 'user') => setInviteRole(value)}>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="admin">Администратор</SelectItem>
                        <SelectItem value="user">Исполнитель</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <Button variant="outline" onClick={() => setIsInviteAdminOpen(false)}>
                    Отмена
                  </Button>
                  <Button
                    onClick={handleInviteAdmin}
                    disabled={isLoading || !inviteEmail.trim() || !inviteWorkspaceId}
                  >
                    Пригласить
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
          </div>

          <Card>
            <CardContent className="pt-6">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Email</TableHead>
                    <TableHead>Workspace</TableHead>
                    <TableHead>Роль</TableHead>
                    <TableHead>Статус</TableHead>
                    <TableHead>Создано</TableHead>
                    <TableHead className="w-[50px]"></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {invitations.map((invitation) => (
                    <TableRow key={invitation.id}>
                      <TableCell className="font-medium">{invitation.email}</TableCell>
                      <TableCell>{invitation.workspace?.name || 'Unknown'}</TableCell>
                      <TableCell>
                        <Badge variant={getRoleBadgeVariant(invitation.role)}>
                          {getRoleLabel(invitation.role)}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {invitation.used_at ? (
                          <Badge variant="secondary">Использовано</Badge>
                        ) : invitation.expires_at && new Date(invitation.expires_at) < new Date() ? (
                          <Badge variant="destructive">Истекло</Badge>
                        ) : (
                          <Badge variant="outline" className="text-green-500 border-green-500">
                            Активно
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {new Date(invitation.created_at).toLocaleDateString('ru-RU')}
                      </TableCell>
                      <TableCell>
                        {!invitation.used_at && (
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => handleDeleteInvitation(invitation.id)}
                          >
                            <Trash2 className="w-4 h-4 text-destructive" />
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                  {invitations.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={6} className="text-center text-muted-foreground">
                        Нет приглашений
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Delete User Confirmation Dialog */}
      <AlertDialog open={deleteUserDialog.open} onOpenChange={(open) => !isDeleting && setDeleteUserDialog({ ...deleteUserDialog, open })}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Удалить пользователя?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div>
                Вы собираетесь полностью удалить пользователя <strong>"{deleteUserDialog.username}"</strong> из системы.
                <br /><br />
                Это действие необратимо. Будут удалены:
                <ul className="list-disc list-inside mt-2">
                  <li>Аккаунт пользователя</li>
                  <li>Все данные профиля</li>
                  <li>Членство во всех workspaces</li>
                </ul>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>Отмена</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteUser}
              disabled={isDeleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isDeleting ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  Удаление...
                </>
              ) : (
                'Удалить'
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete Workspace Confirmation Dialog */}
      <AlertDialog open={deleteWorkspaceDialog.open} onOpenChange={(open) => !isDeleting && setDeleteWorkspaceDialog({ ...deleteWorkspaceDialog, open })}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Удалить workspace?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div>
                Вы собираетесь удалить workspace <strong>"{deleteWorkspaceDialog.workspace?.name}"</strong>.
                <br /><br />
                Это действие необратимо. Будут удалены:
                <ul className="list-disc list-inside mt-2">
                  <li>Все задачи workspace</li>
                  <li>Все приглашения</li>
                  <li>Документация и embeddings</li>
                  <li>Настройки AI и KPI</li>
                  <li>Секреты и API ключи</li>
                  <li>Участники будут отвязаны от workspace</li>
                </ul>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>Отмена</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteWorkspace}
              disabled={isDeleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isDeleting ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  Удаление...
                </>
              ) : (
                'Удалить workspace'
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default SuperAdminPanel;
