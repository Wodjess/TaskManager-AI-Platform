import { useState, useEffect } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { api, parseAccessToken } from '@/integrations/api/client';
import { Loader2, CheckCircle2, XCircle, ExternalLink, GitBranch, Search } from 'lucide-react';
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
  const [orgRepos, setOrgRepos] = useState<string[]>([]);
  const [isLoadingRepos, setIsLoadingRepos] = useState(false);
  
  const [repo, setRepo] = useState('');
  const [branch, setBranch] = useState('main');
  const [branches, setBranches] = useState<string[]>([]);
  const [commits, setCommits] = useState<Commit[]>([]);
  const [selectedCommit, setSelectedCommit] = useState<string | null>(null);
  const [isLoadingBranches, setIsLoadingBranches] = useState(false);
  const [isLoadingCommits, setIsLoadingCommits] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [verificationResult, setVerificationResult] = useState<any>(null);
  const [showVerificationDialog, setShowVerificationDialog] = useState(false);
  const [isFindingFiles, setIsFindingFiles] = useState(false);
  const [fileFinderResult, setFileFinderResult] = useState<any>(null);
  const [showFileFinderDialog, setShowFileFinderDialog] = useState(false);
  const { toast } = useToast();

  // Load repos and force refresh commits when dialog opens
  useEffect(() => {
    if (open) {
      fetchRepos();
      // Force refresh commits if repo and branch are already selected
      if (repo && branch) {
        fetchCommits();
      }
    }
  }, [open]);

  // Load branches when repo changes
  useEffect(() => {
    if (repo) {
      fetchBranches();
    }
  }, [repo]);

  // Auto-load commits when branch is selected
  useEffect(() => {
    if (branch && repo) {
      fetchCommits();
    }
  }, [branch]);

  const fetchRepos = async () => {
    setIsLoadingRepos(true);
    try {
      const data = await api.post<{ repos: { full_name: string }[]; error?: string }>('/edge/get-gitlab-repos', {});
      if (data.error) throw new Error(data.error);

      const repoNames = data.repos.map((r: any) => r.full_name);
      setOrgRepos(repoNames);

      // Set first repo as default
      if (repoNames.length > 0) {
        setRepo(repoNames[0]);
      }
    } catch (error) {
      console.error('Error fetching repos:', error);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось загрузить репозитории из GitLab"
      });
    } finally {
      setIsLoadingRepos(false);
    }
  };

  const fetchBranches = async () => {
    if (!repo) return;

    setIsLoadingBranches(true);
    setBranches([]);
    setBranch('main');

    try {
      console.log('Fetching branches for repo:', repo);
      const data = await api.post<{ branches: { name: string }[]; error?: string }>(
        '/edge/get-gitlab-branches',
        { repo }
      );

      if (data.error) {
        console.error('GitLab API error:', data.error);
        throw new Error(data.error);
      }

      const branchNames = data.branches.map((b: any) => b.name);
      setBranches(branchNames);
      
      console.log('Loaded branches:', branchNames);
      
      // Set default branch to main if it exists, otherwise first branch
      if (branchNames.includes('main')) {
        setBranch('main');
      } else if (branchNames.includes('master')) {
        setBranch('master');
      } else if (branchNames.length > 0) {
        setBranch(branchNames[0]);
      }
    } catch (error) {
      console.error('Error fetching branches:', error);
    } finally {
      setIsLoadingBranches(false);
    }
  };

  const fetchCommits = async () => {
    if (!repo || !branch) {
      return;
    }

    setIsLoadingCommits(true);
    setCommits([]);
    setSelectedCommit(null);
    setVerificationResult(null);

    try {
      console.log('Fetching commits for:', repo, 'branch:', branch, 'author:', username);
      const data = await api.post<{ commits?: Commit[]; error?: string }>(
        '/edge/get-gitlab-commits',
        { repo, branch, author: username }
      );

      if (data.error) {
        throw new Error(data.error);
      }

      setCommits(data.commits || []);
    } catch (error) {
      console.error('Error fetching commits:', error);
    } finally {
      setIsLoadingCommits(false);
    }
  };

  const pollVerificationStatus = async (jobId: string) => {
    const maxAttempts = 180;
    let attempts = 0;
    const workspaceId = parseAccessToken()?.workspace_id;
    if (!workspaceId) {
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось определить workspace для обновления задачи",
      });
      setIsVerifying(false);
      return;
    }

    const poll = async (): Promise<void> => {
      try {
        const data = await api.post<any>('/edge/check-verification', { jobId });

        console.log('Polling status:', data.status);

        if (data.status === 'completed') {
          setVerificationResult(data.result);
          setIsVerifying(false);

          if (data.result.passed) {
            await api.post('/tasks/update', {
              workspace_uuid: workspaceId,
              task_id: taskId,
              patch: {
                github_repo: repo,
                commit_sha: selectedCommit,
                branch: branch,
                code_review_passed: true,
                status: 'completed',
                completed_at: new Date().toISOString(),
                last_ai_verification_at: new Date().toISOString(),
                last_ai_verification_by: currentUserId,
              },
            });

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
            await api.post('/tasks/update', {
              workspace_uuid: workspaceId,
              task_id: taskId,
              patch: {
                last_ai_verification_at: new Date().toISOString(),
                last_ai_verification_by: currentUserId,
              },
            });
            onSuccess();
          }
          return;
        }

        if (data.status === 'failed') {
          setIsVerifying(false);
          throw new Error(data.errorMessage || 'Verification failed');
        }

        attempts++;
        if (attempts >= maxAttempts) {
          setIsVerifying(false);
          throw new Error('Verification timeout');
        }

        setTimeout(poll, 1000);
      } catch (error) {
        console.error('Polling error:', error);
        setIsVerifying(false);
        toast({
          variant: "destructive",
          title: "Ошибка проверки",
          description: error instanceof Error ? error.message : "Не удалось получить результат"
        });
      }
    };

    poll();
  };

  const verifyCommit = async () => {
    if (!selectedCommit) return;

    if (!repo) {
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Укажите репозиторий"
      });
      return;
    }

    if (lastAiVerificationAt) {
      const lastVerification = new Date(lastAiVerificationAt);
      const now = new Date();
      const diffMinutes = (now.getTime() - lastVerification.getTime()) / (1000 * 60);
      
      if (diffMinutes < 30) {
        const remainingMinutes = Math.ceil(30 - diffMinutes);
        toast({
          variant: "destructive",
          title: "Ограничение на проверку",
          description: `Подождите еще ${remainingMinutes} минут`
        });
        return;
      }
    }

    setShowVerificationDialog(true);
    setIsVerifying(true);
    setVerificationResult(null);

    try {
      console.log('Starting verification job...');
      const data = await api.post<{ jobId?: string; error?: string }>('/edge/start-verification', {
        repo,
        commitSha: selectedCommit,
        taskDescription: `${taskTitle}\n\n${taskDescription || 'Нет описания'}`,
        taskId,
      });

      if (data.error) {
        throw new Error(data.error);
      }

      console.log('Verification job started:', data.jobId);
      toast({
        title: "Проверка запущена",
        description: "Ожидайте результатов..."
      });

      if (data.jobId) {
        pollVerificationStatus(data.jobId);
      }
    } catch (error) {
      console.error('Error starting verification:', error);
      setIsVerifying(false);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: error instanceof Error ? error.message : "Не удалось запустить проверку"
      });
    }
  };

  // File Finder functionality
  const pollFileFinderStatus = async (jobId: string) => {
    const maxAttempts = 1500; // 25 minutes
    let attempts = 0;
    const workspaceId = parseAccessToken()?.workspace_id;
    if (!workspaceId) {
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: "Не удалось определить workspace",
      });
      setIsFindingFiles(false);
      return;
    }

    const poll = async (): Promise<void> => {
      try {
        const data = await api.post<any>('/edge/check-file-finder', { jobId });

        console.log('File finder status:', data.status);

        if (data.status === 'completed') {
          setFileFinderResult(data.result);
          setIsFindingFiles(false);

          const filesFound = data.result?.filesFound || [];
          const commitsChecked = data.result?.commitsChecked || [];
          const passed =
            data.result?.passed ??
            (data.result?.confidence >= 75 &&
              (filesFound.length > 0 || commitsChecked.length > 0));
          if (passed) {
            toast({
              title: "✅ Файлы найдены!",
              description: "AI агент нашёл код, соответствующий ТЗ. Задача завершена."
            });

            setTimeout(() => {
              onSuccess();
              onOpenChange(false);
              setShowFileFinderDialog(false);
            }, 2000);
          } else {
            toast({
              variant: "destructive",
              title: "Файлы не найдены",
              description: data.errorMessage || "AI агент не смог найти соответствующий код"
            });
          }
          return;
        }

        if (data.status === 'failed') {
          setIsFindingFiles(false);
          setFileFinderResult(null);
          
          // Check for rate limit error
          if (data.errorMessage?.includes('rate limit')) {
            toast({
              variant: "destructive",
              title: "Rate Limit",
              description: "Мы превысили rate limit, попробуй обычным способом"
            });
          } else {
            toast({
              variant: "destructive",
              title: "Ошибка поиска",
              description: data.errorMessage || "Не удалось выполнить поиск файлов"
            });
          }
          return;
        }

        attempts++;
        if (attempts >= maxAttempts) {
          setIsFindingFiles(false);
          toast({
            variant: "destructive",
            title: "Таймаут",
            description: "Поиск файлов занял слишком много времени"
          });
          return;
        }

        setTimeout(poll, 1000);
      } catch (error) {
        console.error('File finder polling error:', error);
        setIsFindingFiles(false);
        toast({
          variant: "destructive",
          title: "Ошибка",
          description: error instanceof Error ? error.message : "Не удалось получить результат"
        });
      }
    };

    poll();
  };

  const startFileFinder = async () => {
    setShowFileFinderDialog(true);
    setIsFindingFiles(true);
    setFileFinderResult(null);

    try {
      console.log('Starting file finder...');
      const data = await api.post<{ jobId?: string; error?: string }>('/edge/start-file-finder', {
        taskId,
        taskDescription: `${taskTitle}\n\n${taskDescription || 'Нет описания'}`,
      });

      if (data.error) {
        throw new Error(data.error);
      }

      console.log('File finder job started:', data.jobId);
      toast({
        title: "Поиск запущен",
        description: "AI агент ищет файлы..."
      });

      if (data.jobId) {
        pollFileFinderStatus(data.jobId);
      }
    } catch (error) {
      console.error('Error starting file finder:', error);
      setIsFindingFiles(false);
      toast({
        variant: "destructive",
        title: "Ошибка",
        description: error instanceof Error ? error.message : "Не удалось запустить поиск"
      });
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
              <Label htmlFor="repo">Репозиторий (GitLab)</Label>
              <Select 
                value={repo} 
                onValueChange={setRepo} 
                disabled={isLoadingCommits || isLoadingBranches || isLoadingRepos}
              >
                <SelectTrigger id="repo" className="bg-background">
                  <SelectValue placeholder={isLoadingRepos ? "Загрузка..." : "Выберите репозиторий"} />
                </SelectTrigger>
                <SelectContent className="bg-background border border-border z-50">
                  {orgRepos.map((r) => (
                    <SelectItem key={r} value={r} className="hover:bg-muted">
                      {r}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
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

          {!isLoadingCommits && commits.length === 0 && repo && branch && (
            <div className="text-center py-8 text-muted-foreground">
              Коммиты не найдены для автора {username}
            </div>
          )}
          </div>
        </ScrollArea>

        <DialogFooter className="flex-shrink-0">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Отмена
          </Button>
          <Button
            variant="secondary"
            onClick={startFileFinder}
            disabled={isVerifying || isFindingFiles}
          >
            {isFindingFiles ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Поиск...
              </>
            ) : (
              <>
                <Search className="mr-2 h-4 w-4" />
                Найти файлы
              </>
            )}
          </Button>
          <Button
            onClick={verifyCommit}
            disabled={!selectedCommit || isVerifying || isFindingFiles}
          >
            {isVerifying ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Проверка...
              </>
            ) : (
              'Проверить код'
            )}
          </Button>
        </DialogFooter>
      </DialogContent>

      {/* Verification Dialog */}
      <Dialog open={showVerificationDialog} onOpenChange={setShowVerificationDialog}>
        <DialogContent className="w-[80vw] max-w-none">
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
                  Идет анализ кода...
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
                        {verificationResult.passed ? 'Код соответствует требованиям' : 'Требуются доработки'}
                      </h4>
                      <span className="text-sm text-muted-foreground">
                        Уверенность: {verificationResult.confidence}%
                      </span>
                    </div>
                    <p className="text-sm mb-4">{verificationResult.feedback}</p>
                    {verificationResult.issues?.length > 0 && (
                      <div>
                        <h5 className="font-medium mb-2">Замечания:</h5>
                        <ul className="list-disc list-inside text-sm space-y-1">
                          {verificationResult.issues.map((issue: string, i: number) => (
                            <li key={i}>{issue}</li>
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
            <Button onClick={() => setShowVerificationDialog(false)}>
              Закрыть
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* File Finder Dialog */}
      <Dialog open={showFileFinderDialog} onOpenChange={setShowFileFinderDialog}>
        <DialogContent className="w-[80vw] max-w-none">
          <DialogHeader>
            <DialogTitle>
              {isFindingFiles ? 'AI ищет файлы...' : fileFinderResult?.confidence >= 75 ? 'Файлы найдены!' : 'Файлы не найдены'}
            </DialogTitle>
          </DialogHeader>

          <div className="py-6">
            {isFindingFiles ? (
              <div className="flex flex-col items-center justify-center gap-4">
                <Loader2 className="h-12 w-12 animate-spin text-primary" />
                <p className="text-muted-foreground text-center">
                  AI агент автономно ищет файлы, соответствующие ТЗ...
                </p>
                <p className="text-xs text-muted-foreground">
                  Можете закрыть окно — поиск продолжится в фоне
                </p>
              </div>
            ) : fileFinderResult && (
              <div className={`p-6 border rounded-lg ${
                fileFinderResult.confidence >= 75 ? 'border-green-500 bg-green-500/10' : 'border-red-500 bg-red-500/10'
              }`}>
                <div className="flex items-start gap-4">
                  {fileFinderResult.confidence >= 75 ? (
                    <CheckCircle2 className="h-8 w-8 text-green-500 shrink-0 mt-1" />
                  ) : (
                    <XCircle className="h-8 w-8 text-red-500 shrink-0 mt-1" />
                  )}
                  <div className="flex-1">
                    <div className="flex items-center gap-3 mb-3">
                      <h4 className="font-semibold text-lg">
                        {fileFinderResult.confidence >= 75 ? 'Код соответствует ТЗ' : 'Не удалось найти файлы'}
                      </h4>
                      <span className="text-sm text-muted-foreground">
                        Уверенность: {fileFinderResult.confidence}%
                      </span>
                    </div>
                    <p className="text-sm mb-4">{fileFinderResult.reasoning}</p>
                    {fileFinderResult.filesFound?.length > 0 && (
                      <div>
                        <h5 className="font-medium mb-2">Найденные файлы:</h5>
                        <ul className="list-disc list-inside text-sm space-y-1">
                          {fileFinderResult.filesFound.map((file: string, i: number) => (
                            <li key={i} className="font-mono text-xs">{file}</li>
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
            <Button onClick={() => setShowFileFinderDialog(false)}>
              Закрыть
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Dialog>
  );
};

export default CommitSelector;
