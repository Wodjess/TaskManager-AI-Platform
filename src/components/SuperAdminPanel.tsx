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
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { Plus, Building2, Users, Key, Mail, Trash2, Edit, Shield, Settings, Loader2 } from 'lucide-react';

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
    username: string;
    full_name: string;
  };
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
  const [inviteRole, setInviteRole] = useState<'workspace_admin' | 'workspace_user'>('workspace_admin');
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
      const { data, error } = await supabase
        .from('workspaces')
        .select('*')
        .order('created_at', { ascending: false });

      if (error) throw error;

      // Get member counts
      const workspacesWithCounts = await Promise.all(
        (data || []).map(async (ws) => {
          const { count } = await supabase
            .from('workspace_members')
            .select('*', { count: 'exact', head: true })
            .eq('workspace_id', ws.id);
          return { ...ws, member_count: count || 0 };
        })
      );

      setWorkspaces(workspacesWithCounts);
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
      const { data: members, error } = await supabase
        .from('workspace_members')
        .select('id, user_id, role, created_at')
        .eq('workspace_id', workspaceId);

      if (error) throw error;

      // Fetch profiles for members
      const userIds = members?.map(m => m.user_id) || [];
      const { data: profiles } = await supabase
        .from('profiles')
        .select('user_id, username, full_name')
        .in('user_id', userIds);

      const membersWithProfiles = members?.map(member => ({
        ...member,
        profiles: profiles?.find(p => p.user_id === member.user_id),
      })) || [];

      setWorkspaceMembers(membersWithProfiles);
    } catch (error) {
      console.error('Error fetching workspace members:', error);
    }
  };

  const fetchWorkspaceSecrets = async (workspaceId: string) => {
    try {
      const { data, error } = await supabase
        .from('workspace_secrets')
        .select('id, workspace_id, secret_key, created_at')
        .eq('workspace_id', workspaceId);

      if (error) throw error;
      setWorkspaceSecrets(data || []);
    } catch (error) {
      console.error('Error fetching workspace secrets:', error);
    }
  };

  const fetchInvitations = async () => {
    try {
      const { data, error } = await supabase
        .from('invitations')
        .select(`
          id,
          email,
          workspace_id,
          role,
          created_at,
          expires_at,
          used_at
        `)
        .order('created_at', { ascending: false });

      if (error) throw error;

      // Fetch workspace names
      const workspaceIds = [...new Set(data?.map(i => i.workspace_id) || [])];
      const { data: workspacesData } = await supabase
        .from('workspaces')
        .select('id, name')
        .in('id', workspaceIds);

      const invitationsWithWorkspace = data?.map(inv => ({
        ...inv,
        workspace: workspacesData?.find(w => w.id === inv.workspace_id),
      })) || [];

      setInvitations(invitationsWithWorkspace);
    } catch (error) {
      console.error('Error fetching invitations:', error);
    }
  };

  const handleCreateWorkspace = async () => {
    if (!newWorkspaceName.trim()) return;
    setIsLoading(true);

    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');

      const { error } = await supabase
        .from('workspaces')
        .insert({
          name: newWorkspaceName.trim(),
          description: newWorkspaceDescription.trim() || null,
          created_by: user.id,
        });

      if (error) throw error;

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
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');

      // Check if user can be invited (not already invited or registered anywhere)
      const { data: checkResult, error: checkError } = await supabase
        .rpc('check_user_can_be_invited', { check_email: inviteEmail.toLowerCase().trim() });

      if (checkError) {
        console.error('Error checking invitation:', checkError);
        throw checkError;
      }

      const result = checkResult as { can_invite: boolean; reason?: string; workspace_name?: string } | null;
      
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

      const { error } = await supabase
        .from('invitations')
        .insert({
          email: inviteEmail.toLowerCase().trim(),
          workspace_id: inviteWorkspaceId,
          role: inviteRole,
          invited_by: user.id,
        });

      if (error) throw error;

      const roleLabel = inviteRole === 'workspace_admin' ? 'администратора' : 'исполнителя';
      toast({
        title: "Приглашение отправлено",
        description: `Приглашение для ${inviteEmail} (${roleLabel}) создано`,
      });

      setInviteEmail('');
      setInviteWorkspaceId('');
      setInviteRole('workspace_admin');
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
      const { error } = await supabase
        .from('workspace_secrets')
        .upsert({
          workspace_id: selectedWorkspace.id,
          secret_key: newSecretKey.trim(),
          secret_value: newSecretValue.trim(),
        }, {
          onConflict: 'workspace_id,secret_key',
        });

      if (error) throw error;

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
      const { error } = await supabase
        .from('workspace_secrets')
        .delete()
        .eq('id', secretId);

      if (error) throw error;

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
      const { error } = await supabase
        .from('invitations')
        .delete()
        .eq('id', invitationId);

      if (error) throw error;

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
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('Not authenticated');

      const response = await supabase.functions.invoke('delete-user', {
        body: { userId: deleteUserDialog.userId },
      });

      if (response.error) {
        throw new Error(response.error.message || 'Failed to delete user');
      }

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
      // Delete all related data in order (respecting foreign keys)
      // 1. Delete invitations
      await supabase.from('invitations').delete().eq('workspace_id', workspaceId);
      // 2. Delete token_usage_logs
      await supabase.from('token_usage_logs').delete().eq('workspace_id', workspaceId);
      // 3. Delete documentation_queue
      await supabase.from('documentation_queue').delete().eq('workspace_id', workspaceId);
      // 4. Delete documentation_updates
      await supabase.from('documentation_updates').delete().eq('workspace_id', workspaceId);
      // 5. Delete documentation_embeddings
      await supabase.from('documentation_embeddings').delete().eq('workspace_id', workspaceId);
      // 6. Delete daily_summaries
      await supabase.from('daily_summaries').delete().eq('workspace_id', workspaceId);
      // 7. Delete tasks (and verification_jobs will be handled by foreign key cascade)
      await supabase.from('tasks').delete().eq('workspace_id', workspaceId);
      // 8. Delete ai_model_settings
      await supabase.from('ai_model_settings').delete().eq('workspace_id', workspaceId);
      // 9. Delete ai_writer_settings
      await supabase.from('ai_writer_settings').delete().eq('workspace_id', workspaceId);
      // 10. Delete kpi_settings
      await supabase.from('kpi_settings').delete().eq('workspace_id', workspaceId);
      // 11. Delete workspace_secrets
      await supabase.from('workspace_secrets').delete().eq('workspace_id', workspaceId);
      // 12. Delete workspace_members
      await supabase.from('workspace_members').delete().eq('workspace_id', workspaceId);
      // 13. Delete user_roles bound to this workspace (prevents FK violation)
      await supabase.from('user_roles').delete().eq('workspace_id', workspaceId);
      // 14. Finally delete the workspace itself
      const { error } = await supabase.from('workspaces').delete().eq('id', workspaceId);

      if (error) throw error;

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
      case 'workspace_admin':
        return 'default';
      case 'workspace_user':
        return 'secondary';
      default:
        return 'outline';
    }
  };

  const getRoleLabel = (role: string) => {
    switch (role) {
      case 'workspace_admin':
        return 'Администратор';
      case 'workspace_user':
        return 'Исполнитель';
      case 'admin':
        return 'Админ (legacy)';
      case 'user':
        return 'Пользователь (legacy)';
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
              <CardContent className="space-y-6">
                {/* Members section */}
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

                {/* Secrets section */}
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
                    {inviteRole === 'workspace_admin' 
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
                    <Select value={inviteRole} onValueChange={(value: 'workspace_admin' | 'workspace_user') => setInviteRole(value)}>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="workspace_admin">Администратор</SelectItem>
                        <SelectItem value="workspace_user">Исполнитель</SelectItem>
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
