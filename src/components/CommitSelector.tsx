import { useState, useEffect } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/integrations/supabase/client';
import { GitCommit, Loader2, CheckCircle2, XCircle, ExternalLink, GitBranch } from 'lucide-react';
import { format } from 'date-fns';

interface Commit {
  sha: string;
  message: string;
  author: string;
  date: string;
  url: string;
}

interface Repo {
  full_name: string;
  name: string;
  default_branch?: string;
  private?: boolean;
  html_url?: string;
}

interface CommitSelectorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  taskId: string;
  taskTitle: string;
  taskDescription: string;
  username: string;
  onSuccess: () => void;
}

const CommitSelector = ({ open, onOpenChange, taskId, taskTitle, taskDescription, username, onSuccess }: CommitSelectorProps) => {
  const [customRepo, setCustomRepo] = useState('');
  const [useCustomRepo, setUseCustomRepo] = useState(false);
  
  const availableRepos = [
    'The-BM-AI/SalesPrediction_Enterprise',
    'custom',
  ];
  
  const [repo, setRepo] = useState('The-BM-AI/SalesPrediction_Enterprise');
  const [branch, setBranch] = useState('main');
  const [branches, setBranches] = useState<string[]>([]);
  const [commits, setCommits] = useState<Commit[]>([]);
  const [selectedCommit, setSelectedCommit] = useState<string | null>(null);
  const [isLoadingBranches, setIsLoadingBranches] = useState(false);
  const [isLoadingCommits, setIsLoadingCommits] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [verificationResult, setVerificationResult] = useState<any>(null);
  const [orgRepos, setOrgRepos] = useState<Repo[]>([]);
  const [isLoadingRepos, setIsLoadingRepos] = useState(false);
  const { toast } = useToast();

  const getActualRepo = () => {
    if (repo === 'custom' && customRepo.trim()) {
      return customRepo.trim();
    }
    return repo;
  };

  // Load branches when repo changes
  useEffect(() => {
    const actualRepo = getActualRepo();
    if (actualRepo && open && actualRepo !== 'custom') {
      fetchBranches();
    }
  }, [repo, customRepo, open]);

  // Load commits when dialog opens with default repo
  useEffect(() => {
    if (open) {
      fetchRepos();
    }
  }, [open]);

  const fetchRepos = async () => {
    setIsLoadingRepos(true);
    setOrgRepos([]);
    try {
      const { data, error } = await supabase.functions.invoke('get-github-repos', {
        body: { org: 'The-BM-AI' }
      });
      if (error) throw error;
      if (data.error) throw new Error(data.error);

      const repos: Repo[] = (data.repos || []).map((r: any) => ({
        full_name: r.full_name,
        name: r.name,
        default_branch: r.default_branch,
        private: r.private,
        html_url: r.html_url,
      }));
      setOrgRepos(repos);

      // Prefer SalesPrediction_Enterprise if present
      const preferred = repos.find(r => r.full_name === 'The-BM-AI/SalesPrediction_Enterprise');
      const selected = preferred?.full_name || repos[0]?.full_name || 'custom';
      setRepo(selected);

      if (selected && selected !== 'custom') {
        await fetchBranches();
      }

      toast({ title: 'Репозитории загружены', description: `Найдено ${repos.length} репозиториев` });
    } catch (e) {
      console.error('Error fetching repos:', e);
      toast({ variant: 'destructive', title: 'Ошибка загрузки репозиториев', description: e instanceof Error ? e.message : 'Не удалось загрузить репозитории' });
    } finally {
      setIsLoadingRepos(false);
    }
  };

  const fetchBranches = async () => {
    const actualRepo = getActualRepo();
    if (!actualRepo || actualRepo === 'custom') return;

    setIsLoadingBranches(true);
    setBranches([]);
    setBranch('main');

    try {
      console.log('Fetching branches for repo:', actualRepo);
      const { data, error } = await supabase.functions.invoke('get-github-branches', {
        body: { repo: actualRepo }
      });

      if (error) {
        console.error('Supabase function error:', error);
        throw error;
      }

      if (data.error) {
        console.error('GitHub API error:', data.error);
        throw new Error(data.error);
      }

      const branchNames = data.branches.map((b: any) => b.name);
      setBranches(branchNames);
      
      console.log('Loaded branches:', branchNames);
      
      // Set default branch to main if it exists, otherwise first branch
      if (branchNames.includes('main')) {
        setBranch('main');
      } else if (branchNames.length > 0) {
        setBranch(branchNames[0]);
      }

      toast({
        title: "Ветки загружены",
        description: `Найдено ${branchNames.length} веток`
      });
    } catch (error) {
      console.error('Error fetching branches:', error);
      toast({
        variant: "destructive",
        title: "Ошибка загрузки веток",
        description: error instanceof Error ? error.message : "Проверьте название репозитория и права доступа GitHub токена"
      });
    } finally {
      setIsLoadingBranches(false);
    }
  };

  const fetchCommits = async () => {
    const actualRepo = getActualRepo();
    if (!actualRepo || actualRepo === 'custom' || !branch) {
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Выберите репозиторий и ветку"
      });
      return;
    }

    setIsLoadingCommits(true);
    setCommits([]);
    setSelectedCommit(null);
    setVerificationResult(null);

    try {
      console.log('Fetching commits for:', actualRepo, 'branch:', branch, 'author:', username);
      const { data, error } = await supabase.functions.invoke('get-github-commits', {
        body: { repo: actualRepo, branch, author: username }
      });

      if (error) throw error;

      if (data.error) {
        throw new Error(data.error);
      }

      setCommits(data.commits || []);
      
      if (data.commits.length === 0) {
        toast({
          title: "Коммиты не найдены",
          description: "В этом репозитории нет коммитов"
        });
      }
    } catch (error) {
      console.error('Error fetching commits:', error);
      toast({
        variant: "destructive",
        title: "Ошибка загрузки коммитов",
        description: error instanceof Error ? error.message : "Не удалось загрузить коммиты"
      });
    } finally {
      setIsLoadingCommits(false);
    }
  };

  const verifyCommit = async () => {
    if (!selectedCommit) return;

    const actualRepo = getActualRepo();
    if (!actualRepo || actualRepo === 'custom') {
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Укажите корректное название репозитория"
      });
      return;
    }

    setIsVerifying(true);
    setVerificationResult(null);

    try {
      const { data, error } = await supabase.functions.invoke('verify-code-with-ai', {
        body: {
          repo: actualRepo,
          commitSha: selectedCommit,
          taskDescription: `${taskTitle}\n\n${taskDescription || 'Нет описания'}`
        }
      });

      if (error) throw error;

      if (data.error) {
        throw new Error(data.error);
      }

      setVerificationResult(data);

      if (data.passed) {
        // Update task with commit info and mark as code review passed
        const { error: updateError } = await supabase
          .from('tasks')
          .update({
            github_repo: actualRepo,
            commit_sha: selectedCommit,
            code_review_passed: true,
            status: 'completed',
            completed_at: new Date().toISOString()
          })
          .eq('id', taskId);

        if (updateError) throw updateError;

        toast({
          title: "✅ Проверка пройдена!",
          description: "Код соответствует требованиям задачи. Задача завершена."
        });

        onSuccess();
        onOpenChange(false);
      } else {
        toast({
          variant: "destructive",
          title: "❌ Проверка не пройдена",
          description: "Код не полностью соответствует требованиям задачи"
        });
      }
    } catch (error) {
      console.error('Error verifying commit:', error);
      toast({
        variant: "destructive",
        title: "Ошибка проверки",
        description: error instanceof Error ? error.message : "Не удалось проверить код"
      });
    } finally {
      setIsVerifying(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[80vh]">
        <DialogHeader>
          <DialogTitle>Выберите коммит для проверки</DialogTitle>
          <DialogDescription>
            Задача: {taskTitle}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="repo">Репозиторий</Label>
              <Select 
                value={repo} 
                onValueChange={(value) => {
                  setRepo(value);
                  if (value !== 'custom') {
                    setCustomRepo('');
                  }
                }} 
                disabled={isLoadingCommits || isLoadingBranches || isLoadingRepos}
              >
                <SelectTrigger id="repo" className="bg-background">
                  <SelectValue placeholder="Выберите репозиторий" />
                </SelectTrigger>
                <SelectContent className="bg-background border border-border z-50">
                  {orgRepos.map((r) => (
                    <SelectItem key={r.full_name} value={r.full_name} className="hover:bg-muted">
                      {r.full_name}
                    </SelectItem>
                  ))}
                  <SelectItem value="custom" className="hover:bg-muted">
                    Другой репозиторий...
                  </SelectItem>
                </SelectContent>
              </Select>
              {repo === 'custom' && (
                <Input
                  className="mt-2"
                  placeholder="owner/repository"
                  value={customRepo}
                  onChange={(e) => setCustomRepo(e.target.value)}
                  disabled={isLoadingCommits || isLoadingBranches || isLoadingRepos}
                />
              )}
            </div>
            <div>
              <Label htmlFor="branch">Ветка</Label>
              <Select value={branch} onValueChange={setBranch} disabled={isLoadingCommits || isLoadingBranches || branches.length === 0}>
                <SelectTrigger id="branch" className="bg-background">
                  <SelectValue placeholder={isLoadingBranches ? "Загрузка..." : "Выберите ветку"} />
                </SelectTrigger>
                <SelectContent className="bg-background border border-border z-50">
                  {branches.map((b) => (
                    <SelectItem key={b} value={b} className="hover:bg-muted">
                      <div className="flex items-center gap-2">
                        <GitBranch className="h-4 w-4" />
                        {b}
                      </div>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <Button 
            onClick={fetchCommits} 
            disabled={isLoadingCommits || isLoadingBranches || !branch || (repo === 'custom' && !customRepo.trim())}
            className="w-full"
          >
            {isLoadingCommits ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Загрузка коммитов...
              </>
            ) : (
              <>
                <GitCommit className="mr-2 h-4 w-4" />
                Загрузить коммиты
              </>
            )}
          </Button>

          {commits.length > 0 && (
            <ScrollArea className="h-[300px] border rounded-md p-4">
              <div className="space-y-2">
                {commits.map((commit) => (
                  <div
                    key={commit.sha}
                    className={`p-3 border rounded-lg cursor-pointer transition-colors ${
                      selectedCommit === commit.sha
                        ? 'border-primary bg-primary/10'
                        : 'hover:bg-muted'
                    }`}
                    onClick={() => setSelectedCommit(commit.sha)}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex-1 min-w-0">
                        <p className="font-medium text-sm truncate">{commit.message}</p>
                        <div className="flex items-center gap-2 mt-1 text-xs text-muted-foreground">
                          <span>{commit.author}</span>
                          <span>•</span>
                          <span>{format(new Date(commit.date), 'dd.MM.yyyy HH:mm')}</span>
                        </div>
                        <code className="text-xs text-muted-foreground block mt-1">
                          {commit.sha.substring(0, 7)}
                        </code>
                      </div>
                      <a
                        href={commit.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="text-muted-foreground hover:text-foreground"
                      >
                        <ExternalLink className="h-4 w-4" />
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            </ScrollArea>
          )}

          {verificationResult && (
            <div className={`p-4 border rounded-lg ${
              verificationResult.passed ? 'border-green-500 bg-green-500/10' : 'border-red-500 bg-red-500/10'
            }`}>
              <div className="flex items-start gap-3">
                {verificationResult.passed ? (
                  <CheckCircle2 className="h-5 w-5 text-green-500 shrink-0 mt-0.5" />
                ) : (
                  <XCircle className="h-5 w-5 text-red-500 shrink-0 mt-0.5" />
                )}
                <div className="flex-1">
                  <div className="flex items-center gap-2 mb-2">
                    <h4 className="font-semibold">
                      {verificationResult.passed ? 'Проверка пройдена' : 'Проверка не пройдена'}
                    </h4>
                    <Badge variant="outline">
                      Уверенность: {verificationResult.confidence}%
                    </Badge>
                  </div>
                  <p className="text-sm mb-2">{verificationResult.feedback}</p>
                  {verificationResult.issues && verificationResult.issues.length > 0 && (
                    <div className="mt-2">
                      <p className="text-sm font-medium mb-1">Обнаруженные проблемы:</p>
                      <ul className="list-disc list-inside text-sm space-y-1">
                        {verificationResult.issues.map((issue: string, idx: number) => (
                          <li key={idx}>{issue}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Отмена
          </Button>
          <Button
            onClick={verifyCommit}
            disabled={!selectedCommit || isVerifying}
          >
            {isVerifying ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Проверка кода...
              </>
            ) : (
              'Проверить код'
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default CommitSelector;