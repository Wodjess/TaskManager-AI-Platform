import { useState, useEffect, useRef } from 'react';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { api, parseAccessToken } from '@/integrations/api/client';
import { readSSEStream, SSEEvent } from '@/utils/sse';
import { 
  Loader2, 
  CheckCircle2, 
  XCircle, 
  ExternalLink, 
  GitBranch, 
  Bot, 
  Search,
  ArrowLeft
} from 'lucide-react';
import { format } from 'date-fns';
import { cn } from '@/lib/utils';

interface Commit {
  sha: string;
  message: string;
  author: string;
  date: string;
  url: string;
}

interface ToolLogEntry {
  tool: string;
  args?: Record<string, any>;
  status: 'running' | 'completed';
  timestamp: string;
}

interface TaskSubmissionWizardProps {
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

type WizardStep = 
  | 'method-selection'
  | 'ai-search'
  | 'repo-branch'
  | 'commit-selection'
  | 'manual-verification'
  | 'result';

const TaskSubmissionWizard = ({ 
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
}: TaskSubmissionWizardProps) => {
  // Wizard state
  const [step, setStep] = useState<WizardStep>('method-selection');
  const [method, setMethod] = useState<'ai' | 'manual' | null>(null);
  
  // Repository/branch/commit state
  const [orgRepos, setOrgRepos] = useState<string[]>([]);
  const [isLoadingRepos, setIsLoadingRepos] = useState(false);
  const [repo, setRepo] = useState('');
  const [branch, setBranch] = useState('main');
  const [branches, setBranches] = useState<string[]>([]);
  const [commits, setCommits] = useState<Commit[]>([]);
  const [selectedCommit, setSelectedCommit] = useState<string | null>(null);
  const [isLoadingBranches, setIsLoadingBranches] = useState(false);
  const [isLoadingCommits, setIsLoadingCommits] = useState(false);
  
  // Verification state
  const [isVerifying, setIsVerifying] = useState(false);
  const [verificationResult, setVerificationResult] = useState<any>(null);
  
  // File finder state
  const [isFindingFiles, setIsFindingFiles] = useState(false);
  const [fileFinderResult, setFileFinderResult] = useState<any>(null);
  const [toolLog, setToolLog] = useState<ToolLogEntry[]>([]);
  
  // Result state
  const [resultPassed, setResultPassed] = useState(false);
  const [resultData, setResultData] = useState<any>(null);
  
  const { toast } = useToast();

  // Get step index for animation - based on actual DOM order
  const getStepIndex = () => {
    const domOrder: Record<WizardStep, number> = {
      'method-selection': 0,
      'ai-search': 1,
      'repo-branch': 2,
      'commit-selection': 3,
      'manual-verification': 4,
      'result': 5,
    };
    return domOrder[step] ?? 0;
  };

  // Reset when dialog closes
  useEffect(() => {
    if (!open) {
      setTimeout(() => {
        setStep('method-selection');
        setMethod(null);
        setRepo('');
        setBranch('main');
        setBranches([]);
        setCommits([]);
        setSelectedCommit(null);
        setVerificationResult(null);
        setFileFinderResult(null);
        setToolLog([]);
        setResultPassed(false);
        setResultData(null);
        setIsFindingFiles(false);
        setIsVerifying(false);
      }, 300);
    }
  }, [open]);

  // Load repos when dialog opens
  useEffect(() => {
    if (open && step === 'repo-branch' && orgRepos.length === 0) {
      fetchRepos();
    }
  }, [open, step]);

  // Load branches when repo changes
  useEffect(() => {
    if (repo) {
      fetchBranches();
    }
  }, [repo]);

  // Load commits when branch changes
  useEffect(() => {
    if (branch && repo && step === 'commit-selection') {
      fetchCommits();
    }
  }, [branch, step]);

  // Result window never auto-closes - user must click Close button

  const fetchRepos = async () => {
    setIsLoadingRepos(true);
    try {
      const data = await api.post<{ repos: { full_name: string }[]; error?: string }>('/edge/get-gitlab-repos', {});
      if (data.error) throw new Error(data.error);
      const repoNames = data.repos.map((r: any) => r.full_name);
      setOrgRepos(repoNames);
      if (repoNames.length > 0) setRepo(repoNames[0]);
    } catch (error) {
      console.error('Error fetching repos:', error);
      toast({ variant: "destructive", title: "Ошибка", description: "Не удалось загрузить репозитории" });
    } finally {
      setIsLoadingRepos(false);
    }
  };

  const fetchBranches = async () => {
    if (!repo) return;
    setIsLoadingBranches(true);
    setBranches([]);
    try {
      const data = await api.post<{ branches: { name: string }[]; error?: string }>('/edge/get-gitlab-branches', { repo });
      if (data.error) throw new Error(data.error);
      const branchNames = data.branches.map((b: any) => b.name);
      setBranches(branchNames);
      if (branchNames.includes('main')) setBranch('main');
      else if (branchNames.includes('master')) setBranch('master');
      else if (branchNames.length > 0) setBranch(branchNames[0]);
    } catch (error) {
      console.error('Error fetching branches:', error);
    } finally {
      setIsLoadingBranches(false);
    }
  };

  const fetchCommits = async () => {
    if (!repo || !branch) return;
    setIsLoadingCommits(true);
    setCommits([]);
    setSelectedCommit(null);
    try {
      const data = await api.post<{ commits?: Commit[]; error?: string }>('/edge/get-gitlab-commits', { repo, branch, author: username });
      if (data.error) throw new Error(data.error);
      setCommits(data.commits || []);
    } catch (error) {
      console.error('Error fetching commits:', error);
    } finally {
      setIsLoadingCommits(false);
    }
  };

  // === AI File Finder ===
  const startFileFinder = async () => {
    // Check cooldown (30 minutes)
    if (lastAiVerificationAt) {
      const lastVerification = new Date(lastAiVerificationAt);
      const now = new Date();
      const diffMinutes = (now.getTime() - lastVerification.getTime()) / (1000 * 60);
      
      if (diffMinutes < 30) {
        const remainingMinutes = Math.ceil(30 - diffMinutes);
        setMethod('ai');
        setResultPassed(false);
        setResultData({
          confidence: 0,
          reasoning: `Вы можете делать 1 AI запрос раз в 30 минут. Осталось ${remainingMinutes} мин.`,
          filesFound: [],
          type: 'cooldown'
        });
        setStep('result');
        return;
      }
    }

    setMethod('ai');
    setStep('ai-search');
    setIsFindingFiles(true);
    setToolLog([]);
    setFileFinderResult(null);

    try {
      const data = await api.post<{ jobId?: string; error?: string; detail?: string }>('/edge/start-file-finder', {
        taskId,
        taskDescription: `${taskTitle}\n\n${taskDescription || 'Нет описания'}`,
      });

      if (data.error) throw new Error(data.error);
      if (data.detail) throw new Error(data.detail);

      if (data.jobId) {
        // Show toast if resuming existing session
        if ((data as any).resumed) {
          toast({
            title: "Сессия восстановлена",
            description: "Продолжаем отслеживать прогресс поиска",
          });
        }
        // Use SSE streaming instead of polling
        streamFileFinderStatus(data.jobId);
      }
    } catch (error: any) {
      console.error('Error starting file finder:', error);
      setIsFindingFiles(false);
      setStep('method-selection');
      const message = error?.response?.data?.detail || error?.message || "Не удалось запустить поиск";
      toast({ variant: "destructive", title: "Ошибка", description: message });
    }
  };

  // SSE-based streaming for file finder status
  const streamFileFinderStatus = async (jobId: string) => {
    const token = localStorage.getItem('access_token');
    const API_URL = (import.meta.env.VITE_API_URL || 'https://dev.swifttask.ru/api/v1').replace(/^['"]+|['"]+$/g, '');

    try {
      const response = await fetch(`${API_URL}/edge/stream-file-finder-status`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`,
        },
        body: JSON.stringify({ jobId }),
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Failed to connect to stream: ${errorText}`);
      }

      const reader = response.body?.getReader();
      if (!reader) throw new Error('No response body');

      await readSSEStream(reader, {
        onEvent: (event: SSEEvent) => {
          console.log('[SSE] Event:', event.type);
          
          if (event.type === 'tool_log') {
            // Append new tool log entry
            const entry = event.entry as ToolLogEntry;
            setToolLog(prev => [...prev, entry]);
          } else if (event.type === 'status') {
            // Status changed (e.g., pending -> processing)
            console.log('[SSE] Status:', event.status);
          } else if (event.type === 'completed') {
            const result = event.result as { filesFound: string[]; reasoning: string; confidence: number };
            const passed = result.confidence >= 75 && result.filesFound?.length > 0;
            setIsFindingFiles(false);
            setResultPassed(passed);
            setResultData({
              confidence: result.confidence || 0,
              reasoning: result.reasoning || '',
              filesFound: result.filesFound || [],
              type: 'file-finder'
            });
            setStep('result');
            if (passed) onSuccess();
          } else if (event.type === 'failed') {
            const errorMessage = event.errorMessage as string;
            const isRateLimit = errorMessage?.includes('rate limit');
            setIsFindingFiles(false);
            setResultPassed(false);
            const errorReasoning = isRateLimit 
              ? 'Мы превысили rate limit, попробуйте обычным способом' 
              : (errorMessage?.includes('использовано инструментов')
                ? `${errorMessage}. Попробуйте обычный способ сдачи или выберите другую модель AI.`
                : (errorMessage || 'Не удалось выполнить поиск файлов'));
            setResultData({
              confidence: 0,
              reasoning: errorReasoning,
              filesFound: [],
              type: 'file-finder',
              isRateLimit
            });
            setStep('result');
          } else if (event.type === 'timeout') {
            setIsFindingFiles(false);
            setResultPassed(false);
            setResultData({
              confidence: 0,
              reasoning: 'Поиск файлов занял слишком много времени. Попробуйте обычный способ сдачи задачи или выберите другую модель AI.',
              filesFound: [],
              type: 'file-finder'
            });
            setStep('result');
          } else if (event.type === 'error') {
            setIsFindingFiles(false);
            setResultPassed(false);
            setResultData({
              confidence: 0,
              reasoning: (event.message as string) || 'Ошибка при поиске',
              filesFound: [],
              type: 'file-finder'
            });
            setStep('result');
          }
        },
        onError: (error) => {
          console.error('[SSE] Parse error:', error);
        },
        onDone: () => {
          console.log('[SSE] Stream completed');
        },
      });
    } catch (error) {
      console.error('SSE connection error:', error);
      setIsFindingFiles(false);
      setResultPassed(false);
      setResultData({
        confidence: 0,
        reasoning: error instanceof Error ? error.message : 'Ошибка подключения к серверу',
        filesFound: [],
        type: 'file-finder'
      });
      setStep('result');
    }
  };

  // === Manual Verification ===
  const startManualVerification = async () => {
    if (!selectedCommit || !repo) return;

    // Check cooldown (30 minutes)
    if (lastAiVerificationAt) {
      const lastVerification = new Date(lastAiVerificationAt);
      const now = new Date();
      const diffMinutes = (now.getTime() - lastVerification.getTime()) / (1000 * 60);
      
      if (diffMinutes < 30) {
        const remainingMinutes = Math.ceil(30 - diffMinutes);
        setMethod('manual');
        setResultPassed(false);
        setResultData({
          confidence: 0,
          feedback: `Вы можете делать 1 AI запрос раз в 30 минут. Осталось ${remainingMinutes} мин.`,
          issues: [],
          type: 'cooldown'
        });
        setStep('result');
        return;
      }
    }

    setStep('manual-verification');
    setIsVerifying(true);
    setVerificationResult(null);

    try {
      const data = await api.post<{ jobId?: string; error?: string; detail?: string }>('/edge/start-verification', {
        repo,
        commitSha: selectedCommit,
        taskDescription: `${taskTitle}\n\n${taskDescription || 'Нет описания'}`,
        taskId,
      });

      if (data.error) throw new Error(data.error);
      if (data.detail) throw new Error(data.detail);

      if (data.jobId) {
        pollVerificationStatus(data.jobId);
      }
    } catch (error: any) {
      console.error('Error starting verification:', error);
      setIsVerifying(false);
      setStep('commit-selection');
      const message = error?.response?.data?.detail || error?.message || "Не удалось запустить проверку";
      toast({ variant: "destructive", title: "Ошибка", description: message });
    }
  };

  const pollVerificationStatus = async (jobId: string) => {
    const maxAttempts = 180;
    let attempts = 0;
    const workspaceId = parseAccessToken()?.workspace_id;

    const poll = async (): Promise<void> => {
      try {
        const data = await api.post<any>('/edge/check-verification', { jobId });

        if (data.status === 'completed') {
          setIsVerifying(false);
          const passed = data.result?.passed;
          setResultPassed(passed);
          setResultData({
            confidence: data.result?.confidence || 0,
            feedback: data.result?.feedback || '',
            issues: data.result?.issues || [],
            type: 'verification'
          });
          setStep('result');

          if (passed && workspaceId) {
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
            onSuccess();
          } else if (workspaceId) {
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
          setResultPassed(false);
          setResultData({
            confidence: 0,
            feedback: data.errorMessage || 'Проверка не удалась',
            issues: [],
            type: 'verification'
          });
          setStep('result');
          return;
        }

        attempts++;
        if (attempts >= maxAttempts) {
          setIsVerifying(false);
          setResultPassed(false);
          setResultData({
            confidence: 0,
            feedback: 'Проверка заняла слишком много времени',
            issues: [],
            type: 'verification'
          });
          setStep('result');
          return;
        }

        setTimeout(poll, 1000);
      } catch (error) {
        console.error('Polling error:', error);
        setIsVerifying(false);
        setResultPassed(false);
        setResultData({
          confidence: 0,
          feedback: error instanceof Error ? error.message : 'Ошибка при получении результата',
          issues: [],
          type: 'verification'
        });
        setStep('result');
      }
    };

    poll();
  };

  // Navigation handlers
  const handleSelectAI = () => {
    startFileFinder();
  };

  const handleSelectManual = () => {
    setMethod('manual');
    setStep('repo-branch');
    if (orgRepos.length === 0) {
      fetchRepos();
    }
  };

  const handleRepoBranchNext = () => {
    if (!repo || !branch) {
      toast({ variant: "destructive", title: "Ошибка", description: "Выберите репозиторий и ветку" });
      return;
    }
    setStep('commit-selection');
    fetchCommits();
  };

  const handleBackToMethodSelection = () => {
    setMethod(null);
    setStep('method-selection');
  };

  const handleBackToRepoBranch = () => {
    setStep('repo-branch');
    setSelectedCommit(null);
  };

  // Step indicator
  const StepIndicator = () => {
    const steps = method === 'ai' 
      ? ['method-selection', 'ai-search', 'result']
      : ['method-selection', 'repo-branch', 'commit-selection', 'manual-verification', 'result'];
    const currentIndex = steps.indexOf(step);

    return (
      <div className="flex justify-center gap-2 mb-6">
        {steps.map((s, i) => (
          <div
            key={s}
            className={cn(
              "w-2 h-2 rounded-full transition-all duration-300",
              i === currentIndex ? "bg-primary w-6" : 
              i < currentIndex ? "bg-primary/50" : "bg-muted-foreground/30"
            )}
          />
        ))}
      </div>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[80vw] h-[80vh] max-w-none p-0 overflow-hidden">
        <div className="relative overflow-hidden h-full">
          <div 
            className="flex transition-transform duration-300 ease-out h-full"
            style={{ transform: `translateX(-${getStepIndex() * 100}%)` }}
          >
            {/* Step 0: Method Selection */}
            <div className="w-full flex-shrink-0 p-6 flex flex-col" style={{ minWidth: '100%' }}>
              <StepIndicator />
              <h2 className="text-2xl font-bold text-center mb-2">Сдать задачу</h2>
              <p className="text-muted-foreground text-center mb-4">{taskTitle}</p>
              
              <div className="flex-1 flex flex-col items-center justify-center">
                <h2 className="text-3xl font-bold text-center mb-10">Как вы хотите сдать задачу?</h2>
                
                <div className="grid grid-cols-2 gap-8 max-w-3xl w-full">
                  <button
                    onClick={handleSelectAI}
                    className="p-12 border-2 rounded-2xl hover:border-primary hover:shadow-lg transition-all group text-left min-h-[280px]"
                  >
                    <div className="flex flex-col items-center gap-6">
                      <div className="w-24 h-24 rounded-full bg-secondary/50 flex items-center justify-center group-hover:bg-secondary transition-colors">
                        <Bot className="w-12 h-12" />
                      </div>
                      <h3 className="text-2xl font-semibold text-center">Пусть AI найдёт</h3>
                      <p className="text-muted-foreground text-center">
                        AI агент сам найдёт файлы, которые вы сделали, и проверит их
                      </p>
                    </div>
                  </button>
                  
                  <button
                    onClick={handleSelectManual}
                    className="p-12 border-2 rounded-2xl hover:border-primary hover:shadow-lg transition-all group text-left min-h-[280px]"
                  >
                    <div className="flex flex-col items-center gap-6">
                      <div className="w-24 h-24 rounded-full bg-secondary/50 flex items-center justify-center group-hover:bg-secondary transition-colors">
                        <Search className="w-12 h-12" />
                      </div>
                      <h3 className="text-2xl font-semibold text-center">Найду сам</h3>
                      <p className="text-muted-foreground text-center">
                        Выберу репозиторий, ветку и коммит для проверки
                      </p>
                    </div>
                  </button>
                </div>
              </div>
            </div>

            {/* Step 1A: AI Search */}
            <div className="w-full flex-shrink-0 p-6 flex flex-col" style={{ minWidth: '100%' }}>
              <StepIndicator />
              <div className="flex-1 flex flex-col items-center justify-center gap-6">
                <Loader2 className="h-16 w-16 animate-spin text-primary" />
                <h2 className="text-2xl font-bold">AI агент работает...</h2>
                
                {/* Tool Log - показываем 5 последних */}
                <div className="w-full max-w-md mt-6 overflow-hidden">
                  <div className="space-y-2 transition-all duration-300 ease-out">
                    {toolLog.slice(-5).map((entry, i) => (
                      <div 
                        key={`${entry.tool}-${entry.timestamp}-${i}`}
                        className={cn(
                          "flex items-center gap-3 p-3 rounded-lg border transition-all duration-300",
                          "animate-fade-in",
                          entry.status === 'completed' && "bg-green-500/10 border-green-500/30",
                          entry.status === 'running' && "bg-primary/10 border-primary/30 animate-pulse"
                        )}
                      >
                        {entry.status === 'completed' ? (
                          <CheckCircle2 className="w-5 h-5 text-green-500 shrink-0" />
                        ) : (
                          <Loader2 className="w-5 h-5 animate-spin text-primary shrink-0" />
                        )}
                        <span className="font-mono text-sm">{entry.tool}</span>
                        {entry.args && Object.keys(entry.args).length > 0 && (
                          <span className="text-xs text-muted-foreground truncate max-w-[150px]">
                            ({Object.values(entry.args)[0]?.toString().substring(0, 30)})
                          </span>
                        )}
                      </div>
                    ))}
                    {toolLog.length === 0 && (
                      <p className="text-center text-muted-foreground">Инициализация...</p>
                    )}
                  </div>
                  
                  {/* Счётчик общего количества */}
                </div>
                
                <p className="text-sm text-muted-foreground">
                  Можете закрыть окно — поиск продолжится в фоне
                </p>
              </div>
            </div>

            {/* Step 1B: Repo/Branch Selection */}
            <div className="w-full flex-shrink-0 p-6 flex flex-col" style={{ minWidth: '100%' }}>
              <StepIndicator />
              <h2 className="text-2xl font-bold text-center mb-6">Выберите репозиторий и ветку</h2>
              
              <div className="flex-1 flex flex-col justify-center max-w-md mx-auto w-full space-y-6">
                <div className="space-y-2">
                  <Label htmlFor="repo">Репозиторий (GitLab)</Label>
                  <Select value={repo} onValueChange={setRepo} disabled={isLoadingRepos}>
                    <SelectTrigger className="bg-background">
                      <SelectValue placeholder={isLoadingRepos ? "Загрузка..." : "Выберите репозиторий"} />
                    </SelectTrigger>
                    <SelectContent className="bg-background border border-border z-50">
                      {orgRepos.map((r) => (
                        <SelectItem key={r} value={r} className="hover:bg-muted">{r}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="branch">Ветка</Label>
                  <Select value={branch} onValueChange={setBranch} disabled={isLoadingBranches || branches.length === 0}>
                    <SelectTrigger className="bg-background">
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

              <div className="flex justify-between mt-6">
                <Button variant="outline" onClick={handleBackToMethodSelection} className="gap-2">
                  <ArrowLeft className="w-4 h-4" />
                  Назад
                </Button>
                <Button onClick={handleRepoBranchNext} disabled={!repo || !branch || isLoadingBranches}>
                  Далее
                </Button>
              </div>
            </div>

            {/* Step 2B: Commit Selection */}
            <div className="w-full flex-shrink-0 p-6 flex flex-col" style={{ minWidth: '100%' }}>
              <StepIndicator />
              <h2 className="text-2xl font-bold text-center mb-2">Выберите коммит</h2>
              <p className="text-muted-foreground text-center mb-6">
                Коммиты от {username} в {repo} ({branch})
              </p>
              
              <div className="flex-1 min-h-0">
                {isLoadingCommits && (
                  <div className="flex items-center justify-center py-8 text-muted-foreground">
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Загрузка коммитов...
                  </div>
                )}

                {!isLoadingCommits && commits.length > 0 && (
                  <ScrollArea className="h-full border rounded-md p-4">
                    <div className="space-y-2">
                      {commits.map((commit) => (
                        <div
                          key={commit.sha}
                          className={cn(
                            "p-3 border rounded-lg cursor-pointer transition-colors",
                            selectedCommit === commit.sha
                              ? 'border-primary bg-primary/10'
                              : 'hover:bg-muted'
                          )}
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

                {!isLoadingCommits && commits.length === 0 && (
                  <div className="text-center py-8 text-muted-foreground">
                    Коммиты не найдены для автора {username}
                  </div>
                )}
              </div>

              <div className="flex justify-between mt-6">
                <Button variant="outline" onClick={handleBackToRepoBranch} className="gap-2">
                  <ArrowLeft className="w-4 h-4" />
                  Назад
                </Button>
                <Button onClick={startManualVerification} disabled={!selectedCommit}>
                  Начать проверку
                </Button>
              </div>
            </div>

            {/* Step 3B: Manual Verification Loading */}
            <div className="w-full flex-shrink-0 p-6 flex flex-col" style={{ minWidth: '100%' }}>
              <StepIndicator />
              <div className="flex-1 flex flex-col items-center justify-center gap-6">
                <Loader2 className="h-16 w-16 animate-spin text-primary" />
                <h2 className="text-2xl font-bold">Подождите, проверяем код...</h2>
                <p className="text-muted-foreground text-center">
                  AI анализирует ваш коммит на соответствие требованиям задачи
                </p>
              </div>
            </div>

            {/* Step FINAL: Result */}
            <div className="w-full flex-shrink-0 p-6 flex flex-col" style={{ minWidth: '100%' }}>
              <StepIndicator />
              <div className="flex-1 flex flex-col items-center justify-center">
                {resultData?.type === 'cooldown' ? (
                  <>
                    <div className="text-6xl mb-6">😏</div>
                    <h2 className="text-2xl font-bold mb-2">Слишком много раз</h2>
                    <p className="text-muted-foreground text-center mb-6">
                      {resultData.reasoning}
                    </p>
                    <Button variant="outline" onClick={() => onOpenChange(false)}>
                      Закрыть
                    </Button>
                  </>
                ) : (
                  <>
                    <div className={cn(
                      "w-24 h-24 rounded-full flex items-center justify-center mb-6",
                      resultPassed ? "bg-green-500/20" : "bg-red-500/20"
                    )}>
                      {resultPassed ? (
                        <CheckCircle2 className="w-12 h-12 text-green-500" />
                      ) : (
                        <XCircle className="w-12 h-12 text-red-500" />
                      )}
                    </div>
                    
                    <h2 className="text-2xl font-bold mb-2">
                      {resultPassed ? 'Проверка пройдена!' : 'Проверка не пройдена'}
                    </h2>
                    
                    {resultData?.confidence > 0 && (
                      <p className="text-muted-foreground mb-4">
                        Уверенность: {resultData.confidence}%
                      </p>
                    )}
                    
                    {(resultData?.reasoning || resultData?.feedback) && (
                      <div className="w-full flex-1 min-h-0 mb-4">
                        <div className="w-full h-full max-h-48 overflow-y-auto bg-muted/30 rounded-lg p-4">
                          <p className="text-sm whitespace-pre-wrap">
                            {resultData.reasoning || resultData.feedback}
                          </p>
                        </div>
                      </div>
                    )}
                    
                    {resultData?.filesFound?.length > 0 && (
                      <div className="mt-4 max-w-md w-full">
                        <h4 className="font-medium mb-2 text-center">Найденные файлы:</h4>
                        <ul className="text-sm font-mono bg-muted/50 rounded-lg p-3 max-h-32 overflow-y-auto">
                          {resultData.filesFound.map((f: string, i: number) => (
                            <li key={i} className="truncate">{f}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {resultData?.issues?.length > 0 && (
                      <div className="mt-4 max-w-md w-full">
                        <h4 className="font-medium mb-2 text-center">Замечания:</h4>
                        <ul className="text-sm bg-muted/50 rounded-lg p-3 space-y-1">
                          {resultData.issues.map((issue: string, i: number) => (
                            <li key={i}>{issue}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    
                  <div className="mt-8 flex gap-4">
                    <Button variant="outline" onClick={() => onOpenChange(false)}>
                      Закрыть
                    </Button>
                    {!resultPassed && resultData?.isRateLimit && (
                      <Button onClick={handleSelectManual}>
                        Попробовать вручную
                      </Button>
                    )}
                  </div>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default TaskSubmissionWizard;
