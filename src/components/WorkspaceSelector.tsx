import { useState } from 'react';
import { useWorkspace } from '@/hooks/useWorkspace';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { ChevronDown, Plus, Building2, Trash2, Loader2 } from 'lucide-react';

export const WorkspaceSelector = () => {
  const { workspaces, currentWorkspace, loading, createWorkspace, deleteWorkspace, switchWorkspace, isWorkspaceAdmin } = useWorkspace();
  const { toast } = useToast();
  const [isCreateDialogOpen, setIsCreateDialogOpen] = useState(false);
  const [newWorkspaceName, setNewWorkspaceName] = useState('');
  const [newWorkspaceDescription, setNewWorkspaceDescription] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [switchingToId, setSwitchingToId] = useState<string | null>(null);

  const handleSwitchWorkspace = (workspace: any) => {
    console.log('🔄 WorkspaceSelector: Starting switch to:', workspace.name);
    console.log('🔄 WorkspaceSelector: Target workspace ID:', workspace.id);
    setSwitchingToId(workspace.id);
    
    // Immediately call switchWorkspace without delay
    switchWorkspace(workspace);
    
    // Clear switching state after a short delay
    setTimeout(() => {
      setSwitchingToId(null);
    }, 500);
  };

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newWorkspaceName.trim()) return;

    setIsCreating(true);
    const { error } = await createWorkspace(newWorkspaceName, newWorkspaceDescription);
    
    if (error) {
      toast({
        title: "Error",
        description: error.message || "Failed to create workspace",
        variant: "destructive",
      });
    } else {
      toast({
        title: "Success",
        description: "Workspace created successfully",
      });
      setIsCreateDialogOpen(false);
      setNewWorkspaceName('');
      setNewWorkspaceDescription('');
    }
    setIsCreating(false);
  };

  const handleDeleteWorkspace = async (workspaceId: string, workspaceName: string) => {
    setIsDeleting(true);
    const { error } = await deleteWorkspace(workspaceId);
    
    if (error) {
      toast({
        title: "Error",
        description: error.message || "Failed to delete workspace",
        variant: "destructive",
      });
    } else {
      toast({
        title: "Success",
        description: `Workspace "${workspaceName}" deleted successfully`,
      });
    }
    setIsDeleting(false);
  };

  if (loading) {
    return (
      <Button variant="outline" disabled>
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        Loading workspaces...
      </Button>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" className="min-w-[200px] justify-between">
            <div className="flex items-center">
              <Building2 className="mr-2 h-4 w-4" />
              <span className="truncate">
                {currentWorkspace?.name || 'Select Workspace'}
              </span>
              {switchingToId && (
                <Loader2 className="ml-2 h-3 w-3 animate-spin" />
              )}
            </div>
            <ChevronDown className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-[200px]">
          <DropdownMenuLabel>Workspaces</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {workspaces.length > 0 ? workspaces.map((workspace) => (
            <div key={workspace.id} className="flex items-center justify-between">
              <DropdownMenuItem
                onClick={() => handleSwitchWorkspace(workspace)}
                className={`flex-1 cursor-pointer ${currentWorkspace?.id === workspace.id ? 'bg-muted' : ''}`}
              >
                <div className="flex items-center gap-2">
                  {switchingToId === workspace.id ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Building2 className="h-3 w-3" />
                  )}
                  <div className="flex flex-col">
                    <span className="font-medium">{workspace.name}</span>
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span>{workspace.user_role}</span>
                      <span>•</span>
                      <span className="bg-primary/10 px-1.5 py-0.5 rounded text-xs">
                        ID: {workspace.id.slice(0, 8)}...
                      </span>
                    </div>
                  </div>
                </div>
              </DropdownMenuItem>
              {isWorkspaceAdmin(workspace.id) && workspaces.length > 1 && (
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 w-8 p-0 text-destructive hover:text-destructive hover:bg-destructive/10"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Delete Workspace</AlertDialogTitle>
                      <AlertDialogDescription>
                        Are you sure you want to delete "{workspace.name}"? This action cannot be undone and will permanently delete all tasks and data in this workspace.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancel</AlertDialogCancel>
                      <AlertDialogAction
                        onClick={() => handleDeleteWorkspace(workspace.id, workspace.name)}
                        className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                        disabled={isDeleting}
                      >
                        {isDeleting ? (
                          <>
                            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                            Deleting...
                          </>
                        ) : (
                          'Delete Workspace'
                        )}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              )}
            </div>
          )) : (
            <DropdownMenuItem disabled>
              <span className="text-muted-foreground">No workspaces available</span>
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <Dialog open={isCreateDialogOpen} onOpenChange={setIsCreateDialogOpen}>
            <DialogTrigger asChild>
              <DropdownMenuItem onSelect={(e) => e.preventDefault()}>
                <Plus className="mr-2 h-4 w-4" />
                Create Workspace
              </DropdownMenuItem>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Create New Workspace</DialogTitle>
                <DialogDescription>
                  Create a new workspace to organize your tasks and team members.
                </DialogDescription>
              </DialogHeader>
              <form onSubmit={handleCreateWorkspace} className="space-y-4">
                <div>
                  <Label htmlFor="workspace-name">Workspace Name</Label>
                  <Input
                    id="workspace-name"
                    value={newWorkspaceName}
                    onChange={(e) => setNewWorkspaceName(e.target.value)}
                    placeholder="Enter workspace name"
                    required
                  />
                </div>
                <div>
                  <Label htmlFor="workspace-description">Description (optional)</Label>
                  <Textarea
                    id="workspace-description"
                    value={newWorkspaceDescription}
                    onChange={(e) => setNewWorkspaceDescription(e.target.value)}
                    placeholder="Enter workspace description"
                    rows={3}
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setIsCreateDialogOpen(false)}
                  >
                    Cancel
                  </Button>
                  <Button type="submit" disabled={isCreating}>
                    {isCreating ? (
                      <>
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        Creating...
                      </>
                    ) : (
                      <>
                        <Plus className="mr-2 h-4 w-4" />
                        Create Workspace
                      </>
                    )}
                  </Button>
                </div>
              </form>
            </DialogContent>
          </Dialog>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
};