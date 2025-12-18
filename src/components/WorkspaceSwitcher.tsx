import { useState, useEffect } from 'react';
import { Building2, ChevronDown, Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';

interface Workspace {
  id: string;
  name: string;
  description: string | null;
}

const CURRENT_WORKSPACE_KEY = 'current_workspace_id';

export const useCurrentWorkspace = () => {
  const [currentWorkspaceId, setCurrentWorkspaceId] = useState<string | null>(() => {
    return localStorage.getItem(CURRENT_WORKSPACE_KEY);
  });

  const setWorkspace = (workspaceId: string) => {
    localStorage.setItem(CURRENT_WORKSPACE_KEY, workspaceId);
    setCurrentWorkspaceId(workspaceId);
  };

  return { currentWorkspaceId, setWorkspace };
};

const WorkspaceSwitcher = () => {
  const { user } = useAuth();
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [currentWorkspace, setCurrentWorkspace] = useState<Workspace | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user) return;
    
    const fetchWorkspaces = async () => {
      try {
        // Fetch workspaces user is a member of
        const { data: memberData, error: memberError } = await supabase
          .from('workspace_members')
          .select('workspace_id')
          .eq('user_id', user.id);

        if (memberError) {
          console.error('Error fetching workspace memberships:', memberError);
          setLoading(false);
          return;
        }

        if (!memberData || memberData.length === 0) {
          setLoading(false);
          return;
        }

        const workspaceIds = memberData.map(m => m.workspace_id);

        // Fetch workspace details
        const { data: workspacesData, error: workspacesError } = await supabase
          .from('workspaces')
          .select('id, name, description')
          .in('id', workspaceIds)
          .eq('is_active', true);

        if (workspacesError) {
          console.error('Error fetching workspaces:', workspacesError);
          setLoading(false);
          return;
        }

        setWorkspaces(workspacesData || []);

        // Set current workspace from localStorage or default to first
        const savedWorkspaceId = localStorage.getItem(CURRENT_WORKSPACE_KEY);
        const savedWorkspace = workspacesData?.find(w => w.id === savedWorkspaceId);
        
        if (savedWorkspace) {
          setCurrentWorkspace(savedWorkspace);
        } else if (workspacesData && workspacesData.length > 0) {
          setCurrentWorkspace(workspacesData[0]);
          localStorage.setItem(CURRENT_WORKSPACE_KEY, workspacesData[0].id);
        }

        setLoading(false);
      } catch (error) {
        console.error('Error in fetchWorkspaces:', error);
        setLoading(false);
      }
    };

    fetchWorkspaces();
  }, [user]);

  const handleWorkspaceSelect = (workspace: Workspace) => {
    setCurrentWorkspace(workspace);
    localStorage.setItem(CURRENT_WORKSPACE_KEY, workspace.id);
    // Reload page to refresh data with new workspace context
    window.location.reload();
  };

  // Don't show if only one workspace or loading
  if (loading || workspaces.length <= 1) {
    return null;
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="gap-2">
          <Building2 className="h-4 w-4" />
          <span className="max-w-[150px] truncate">
            {currentWorkspace?.name || 'Выберите workspace'}
          </span>
          <ChevronDown className="h-3 w-3 opacity-50" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[200px]">
        {workspaces.map((workspace) => (
          <DropdownMenuItem
            key={workspace.id}
            onClick={() => handleWorkspaceSelect(workspace)}
            className="flex items-center justify-between"
          >
            <span className="truncate">{workspace.name}</span>
            {currentWorkspace?.id === workspace.id && (
              <Check className="h-4 w-4 text-primary" />
            )}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export default WorkspaceSwitcher;
