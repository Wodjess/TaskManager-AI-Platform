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

interface CommitSelectorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  taskId: string;
  taskTitle: string;
  taskDescription: string;
  username: string;
  onSuccess: () => void;
  lastAiVerificationAt?: string | null;
  lastAiVerificationBy?: string | null;
  currentUserId: string;
}

const CommitSelector = ({ 
  open, 
  onOpenChange, 
  taskId, 
  taskTitle, 
  taskDescription, 
  username, 
  onSuccess,
  lastAiVerificationAt,
  lastAiVerificationBy,
  currentUserId
}: CommitSelectorProps) => {
  const [customRepo, setCustomRepo] = useState('');
  const [orgRepos, setOrgRepos] = useState<string[]>([]);
  const [isLoadingRepos, setIsLoadingRepos] = useState(false);
  
  const [repo, setRepo] = useState('The-BM-AI/SalesPrediction_Enterprise');
  const [branch, setBranch] = useState('main');
  const [branches, setBranches] = useState<string[]>([]);
  const [commits, setCommits] = useState<Commit[]>([]);
  const [selectedCommit, setSelectedCommit] = useState<string | null>(null);
  const [isLoadingBranches, setIsLoadingBranches] = useState(false);
  const [isLoadingCommits, setIsLoadingCommits] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [verificationResult, setVerificationResult] = useState<any>(null);
  const [showVerificationDialog, setShowVerificationDialog] = useState(false);
  const { toast } = useToast();

  const getActualRepo = () => {
    if (repo === 'custom' && customRepo.trim()) {
      return customRepo.trim();
    }
    return repo;
  };

  // Load repos when dialog opens
  useEffect(() => {
    if (open) {
      fetchRepos();
    }
  }, [open]);

  // Load branches when repo changes
  useEffect(() => {
    const actualRepo = getActualRepo();
    if (actualRepo && actualRepo !== 'custom' && branches.length === 0) {
      fetchBranches();
    }
  }, [repo, customRepo]);

  // Auto-load commits when branch is selected
  useEffect(() => {
    if (branch && repo && repo !== 'custom') {
      fetchCommits();
    }
  }, [branch]);

  const fetchRepos = async () => {
    setIsLoadingRepos(true);
    try {
      const { data, error } = await supabase.functions.invoke('get-github-repos', {
        body: { org: 'The-BM-AI' }
      });

      if (error) throw error;
      if (data.error) throw new Error(data.error);

      const repoNames = data.repos.map((r: any) => r.full_name);
      setOrgRepos(repoNames);

      // Set default repo if SalesPrediction_Enterprise exists
      if (repoNames.includes('The-BM-AI/SalesPrediction_Enterprise')) {
        setRepo('The-BM-AI/SalesPrediction_Enterprise');
      } else if (repoNames.length > 0) {
        setRepo(repoNames[0]);
      }

      toast({
        title: "Репозитории загружены",
        description: `Найдено ${repoNames.length} репозиториев`
      });
    } catch (error) {
      console.error('Error fetching repos:', error);
      toast({
        variant: "destructive",
        title: "Ошибка загрузки репозиториев",
        description: error instanceof Error ? error.message : "Не удалось загрузить репозитории"
      });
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

    // Check if 30 minutes have passed since last verification
    if (lastAiVerificationAt) {
      const lastVerification = new Date(lastAiVerificationAt);
      const now = new Date();
      const diffMinutes = (now.getTime() - lastVerification.getTime()) / (1000 * 60);
      
      if (diffMinutes < 30) {
        const remainingMinutes = Math.ceil(30 - diffMinutes);
        toast({
          variant: "destructive",
          title: "Ограничение на проверку",
          description: `Подождите еще ${remainingMinutes} минут перед следующей AI-проверкой`
        });
        return;
      }
    }

    setShowVerificationDialog(true);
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
            completed_at: new Date().toISOString(),
            last_ai_verification_at: new Date().toISOString(),
            last_ai_verification_by: currentUserId
          })
          .eq('id', taskId);

        if (updateError) throw updateError;

        toast({
          title: "✅ Проверка пройдена!",
          description: "Код соответствует требованиям задачи. Задача завершена."
        });

        setTimeout(() => {
          onSuccess();
          onOpenChange(false);
          setShowVerificationDialog(false);
        }, 2000);
      } else {
        // Update last verification time even if check failed
        const { error: updateError } = await supabase
          .from('tasks')
          .update({
            last_ai_verification_at: new Date().toISOString(),
            last_ai_verification_by: currentUserId
          })
          .eq('id', taskId);

        if (updateError) throw updateError;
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
      <DialogContent className="w-[80vw] h-[80vh] max-w-none flex flex-col p-6">
        <DialogHeader className="flex-shrink-0">
          <DialogTitle>Выберите коммит для проверки</DialogTitle>
          <DialogDescription>
            Задача: {taskTitle}
          </DialogDescription>
        </DialogHeader>

        <ScrollArea className="flex-1 pr-4">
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
                    <SelectItem key={r} value={r} className="hover:bg-muted">
                      {r}
                    </SelectItem>
                  ))}
                  <SelectItem key="custom" value="custom" className="hover:bg-muted">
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
              <Select value={branch} onValueChange={setBranch} disabled={isLoadingCommits || isLoadingBranches || isLoadingRepos || branches.length === 0}>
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

          {isLoadingCommits && (
            <div className="flex items-center justify-center py-4 text-muted-foreground">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Загрузка коммитов...
            </div>
          )}

          {commits.length > 0 && (
            <ScrollArea className="flex-1 border rounded-md p-4">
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
          </div>
        </ScrollArea>

        <DialogFooter className="flex-shrink-0">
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

      {/* Verification Dialog */}
      <Dialog open={showVerificationDialog} onOpenChange={setShowVerificationDialog}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {isVerifying ? 'Проверка кода...' : verificationResult?.passed ? 'Проверка пройдена!' : 'Проверка не пройдена'}
            </DialogTitle>
          </DialogHeader>

          <div className="py-6">
            {isVerifying ? (
              <div className="flex flex-col items-center justify-center gap-4">
                <Loader2 className="h-12 w-12 animate-spin text-primary" />
                <p className="text-muted-foreground text-center">
                  Пожалуйста, подождите. Идет анализ вашего кода...
                </p>
              </div>
            ) : verificationResult && (
              <div className={`p-6 border rounded-lg ${
                verificationResult.passed ? 'border-green-500 bg-green-500/10' : 'border-red-500 bg-red-500/10'
              }`}>
                <div className="flex items-start gap-4">
                  {verificationResult.passed ? (
                    <CheckCircle2 className="h-8 w-8 text-green-500 shrink-0 mt-1" />
                  ) : (
                    <XCircle className="h-8 w-8 text-red-500 shrink-0 mt-1" />
                  )}
                  <div className="flex-1">
                    <div className="flex items-center gap-3 mb-3">
                      <h4 className="font-semibold text-lg">
                        {verificationResult.passed ? 'Код соответствует требованиям' : 'Обнаружены проблемы'}
                      </h4>
                      <Badge variant="outline" className="text-sm">
                        Уверенность: {verificationResult.confidence}%
                      </Badge>
                    </div>
                    <p className="text-sm mb-4 leading-relaxed">{verificationResult.feedback}</p>
                    {verificationResult.issues && verificationResult.issues.length > 0 && (
                      <div className="mt-4">
                        <p className="text-sm font-medium mb-2">Обнаруженные проблемы:</p>
                        <ul className="list-disc list-inside text-sm space-y-2">
                          {verificationResult.issues.map((issue: string, idx: number) => (
                            <li key={idx} className="leading-relaxed">{issue}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {!isVerifying && (
            <DialogFooter>
              <Button onClick={() => setShowVerificationDialog(false)}>
                Закрыть
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
    </Dialog>
  );
};

export default CommitSelector;