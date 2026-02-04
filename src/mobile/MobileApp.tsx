import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  Clock,
  Loader2,
  Play,
  XCircle,
} from "lucide-react";
import {
  AccessTokenPayload,
  clearAuthTokens,
  parseAccessToken,
  setAuthTokens,
} from "@/integrations/api/client";
import { mobileApi, SessionExpiredError } from "./mobileApi";

interface TokenPair {
  access_token: string;
  refresh_token: string;
}

type TaskStatus = "pending" | "in_progress" | "completed";

interface Task {
  id: string;
  title: string;
  description?: string | null;
  status: TaskStatus;
  priority: number;
  deadline?: string | null;
  created_at: string;
  last_ai_verification_at?: string | null;
}

interface Commit {
  sha: string;
  message: string;
  author: string;
  date: string;
}

interface VerificationResult {
  passed: boolean;
  confidence: number;
  feedback: string;
  issues: string[];
}

const CURRENT_WORKSPACE_KEY = "current_workspace_id";

const getStatusIcon = (status: TaskStatus) => {
  switch (status) {
    case "completed":
      return <CheckCircle2 className="h-3.5 w-3.5" />;
    case "in_progress":
      return <Play className="h-3.5 w-3.5" />;
    default:
      return <Clock className="h-3.5 w-3.5" />;
  }
};

const getStatusColor = (status: TaskStatus) => {
  switch (status) {
    case "completed":
      return "bg-emerald-500/10 text-emerald-400 border-emerald-600/30 dark:text-emerald-300 dark:border-emerald-600/40";
    case "in_progress":
      return "bg-blue-500/10 text-blue-400 border-blue-600/30 dark:text-blue-300 dark:border-blue-600/40";
    default:
      return "bg-slate-500/10 text-slate-400 border-slate-600/30 dark:text-slate-300 dark:border-slate-600/40";
  }
};

const getStatusText = (status: TaskStatus) => {
  switch (status) {
    case "completed":
      return "Выполнено";
    case "in_progress":
      return "В работе";
    default:
      return "Ожидает";
  }
};

const getPriorityColor = (priority: number) => {
  if (priority >= 8) return "text-purple-400 dark:text-purple-300";
  if (priority >= 6) return "text-blue-400 dark:text-blue-300";
  if (priority >= 4) return "text-cyan-400 dark:text-cyan-300";
  return "text-muted-foreground";
};

const getPriorityText = (priority: number) => {
  if (priority >= 8) return "Высокий";
  if (priority >= 6) return "Средний";
  if (priority >= 4) return "Низкий";
  return "Очень низкий";
};

const isOverdue = (deadline?: string | null) => {
  if (!deadline) return false;
  return new Date(deadline) < new Date();
};

const getDeadlineColor = (deadline: string | null | undefined, status: TaskStatus) => {
  if (status === "completed") return "text-muted-foreground";
  if (!deadline) return "text-muted-foreground";
  if (isOverdue(deadline)) return "text-purple-400 dark:text-purple-300";

  const deadlineDate = new Date(deadline);
  const now = new Date();
  const diffDays = Math.ceil(
    (deadlineDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)
  );

  if (diffDays <= 1) return "text-blue-400 dark:text-blue-300";
  if (diffDays <= 3) return "text-cyan-400 dark:text-cyan-300";
  return "text-muted-foreground";
};

const checkCooldown = (
  lastAiVerificationAt?: string | null
): { blocked: boolean; remainingMinutes: number } => {
  if (lastAiVerificationAt) {
    const lastVerification = new Date(lastAiVerificationAt);
    const now = new Date();
    const diffMinutes = (now.getTime() - lastVerification.getTime()) / (1000 * 60);

    if (diffMinutes < 30) {
      return { blocked: true, remainingMinutes: Math.ceil(30 - diffMinutes) };
    }
  }
  return { blocked: false, remainingMinutes: 0 };
};

const isAdminPayload = (payload: AccessTokenPayload | null) => {
  if (!payload) return false;
  if (payload.is_super_admin) return true;
  const role = (payload.role || "user").toLowerCase();
  if (role === "user") return false;
  return role.includes("admin");
};

const MarkdownContent = ({ content }: { content: string }) => {
  const processed = useMemo(
    () => content.replace(/^~\s*(.+)$/gm, "## $1"),
    [content]
  );

  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        h1: ({ children }) => (
          <h1 className="text-sm font-semibold text-foreground mb-2">
            {children}
          </h1>
        ),
        h2: ({ children }) => (
          <h2 className="text-sm font-semibold text-foreground mb-2">
            {children}
          </h2>
        ),
        h3: ({ children }) => (
          <h3 className="text-sm font-semibold text-foreground mb-2">
            {children}
          </h3>
        ),
        p: ({ children }) => (
          <p className="text-sm leading-6 text-foreground mb-2 last:mb-0">
            {children}
          </p>
        ),
        ul: ({ children }) => (
          <ul className="list-disc ml-5 text-sm text-foreground mb-2 last:mb-0">
            {children}
          </ul>
        ),
        ol: ({ children }) => (
          <ol className="list-decimal ml-5 text-sm text-foreground mb-2 last:mb-0">
            {children}
          </ol>
        ),
        li: ({ children }) => <li className="mb-1">{children}</li>,
        code: ({ inline, children }) =>
          inline ? (
            <code className="rounded bg-muted/50 px-1 py-0.5 text-xs text-foreground">
              {children}
            </code>
          ) : (
            <pre className="rounded-md bg-muted/40 p-3 text-xs text-foreground overflow-x-auto">
              <code>{children}</code>
            </pre>
          ),
        a: ({ href, children }) => (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline underline-offset-4"
          >
            {children}
          </a>
        ),
        blockquote: ({ children }) => (
          <blockquote className="border-l-2 border-border pl-3 text-sm text-muted-foreground mb-2 last:mb-0">
            {children}
          </blockquote>
        ),
      }}
    >
      {processed}
    </ReactMarkdown>
  );
};

const MobileApp = () => {
  const [user, setUser] = useState<AccessTokenPayload | null>(() =>
    parseAccessToken()
  );
  const [workspaceId, setWorkspaceId] = useState<string | null>(() =>
    localStorage.getItem(CURRENT_WORKSPACE_KEY)
  );
  const [tasks, setTasks] = useState<Task[]>([]);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [tasksError, setTasksError] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [profileUsername, setProfileUsername] = useState<string | null>(null);

  const [verificationTaskId, setVerificationTaskId] = useState<string | null>(null);
  const [verificationStep, setVerificationStep] = useState<
    "idle" | "form" | "running" | "result"
  >("idle");
  const [verificationError, setVerificationError] = useState<string | null>(null);
  const [verificationResult, setVerificationResult] =
    useState<VerificationResult | null>(null);
  const [verificationResultType, setVerificationResultType] = useState<
    "cooldown" | "verification" | null
  >(null);
  const [verificationJobId, setVerificationJobId] = useState<string | null>(null);
  const [repos, setRepos] = useState<string[]>([]);
  const [branches, setBranches] = useState<string[]>([]);
  const [commits, setCommits] = useState<Commit[]>([]);
  const [selectedRepo, setSelectedRepo] = useState("");
  const [selectedBranch, setSelectedBranch] = useState("");
  const [selectedCommit, setSelectedCommit] = useState<string | null>(null);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [loadingBranches, setLoadingBranches] = useState(false);
  const [loadingCommits, setLoadingCommits] = useState(false);
  const verificationParamsRef = useRef<{
    repo: string;
    branch: string;
    commitSha: string;
  } | null>(null);
  const verificationTaskIdRef = useRef<string | null>(null);
  const pollRef = useRef<number | null>(null);

  const isAdmin = useMemo(() => isAdminPayload(user), [user]);

  const handleAuthExpired = useCallback(() => {
    clearAuthTokens();
    setUser(null);
    setWorkspaceId(null);
    setTasks([]);
  }, []);

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key === "access_token" || event.key === "refresh_token") {
        setUser(parseAccessToken());
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  useEffect(() => {
    if (!user) return;

    let active = true;
    (async () => {
      try {
        const profile = await mobileApi.get<{ username?: string }>("/profiles/me");
        if (!active) return;
        setProfileUsername(profile?.username ?? null);
      } catch (error) {
        if (error instanceof SessionExpiredError) {
          handleAuthExpired();
          return;
        }
        setProfileUsername(null);
      }
    })();

    return () => {
      active = false;
    };
  }, [user?.sub, handleAuthExpired]);

  useEffect(() => {
    if (!user || isAdmin) {
      setWorkspaceId(null);
      return;
    }

    if (user.workspace_id) {
      localStorage.setItem(CURRENT_WORKSPACE_KEY, user.workspace_id);
      setWorkspaceId(user.workspace_id);
      return;
    }

    const saved = localStorage.getItem(CURRENT_WORKSPACE_KEY);
    if (saved) {
      setWorkspaceId(saved);
      return;
    }

    let active = true;
    (async () => {
      try {
        const workspaces = await mobileApi.get<{ id: string }[]>("/workspaces");
        if (!active) return;
        if (workspaces.length > 0) {
          localStorage.setItem(CURRENT_WORKSPACE_KEY, workspaces[0].id);
          setWorkspaceId(workspaces[0].id);
        }
      } catch (error) {
        if (error instanceof SessionExpiredError) {
          handleAuthExpired();
          return;
        }
        setTasksError("Не удалось загрузить рабочее пространство");
      }
    })();

    return () => {
      active = false;
    };
  }, [user, isAdmin, handleAuthExpired]);

  const loadTasks = useCallback(async () => {
    if (!user?.sub || !workspaceId) return;
    setTasksLoading(true);
    setTasksError(null);
    try {
      const response = await mobileApi.post<{ items: Task[] }>("/tasks/list", {
        workspace_uuid: workspaceId,
        filters: {
          assigned_to: user.sub,
        },
        sort: {
          field: "priority",
          direction: "desc",
        },
      });

      const sorted = [...response.items].sort((a, b) => {
        if (a.priority === b.priority) {
          return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
        }
        return b.priority - a.priority;
      });

      setTasks(sorted);
    } catch (error) {
      if (error instanceof SessionExpiredError) {
        handleAuthExpired();
        return;
      }
      const message = error instanceof Error ? error.message : "Не удалось загрузить задачи";
      setTasksError(message);
    } finally {
      setTasksLoading(false);
    }
  }, [user?.sub, workspaceId, handleAuthExpired]);

  useEffect(() => {
    if (!user || isAdmin || !workspaceId) return;
    loadTasks();
  }, [user, isAdmin, workspaceId, loadTasks]);

  useEffect(() => {
    return () => {
      if (pollRef.current) {
        window.clearTimeout(pollRef.current);
      }
    };
  }, []);

  const closeVerification = () => {
    if (pollRef.current) {
      window.clearTimeout(pollRef.current);
      pollRef.current = null;
    }
    verificationParamsRef.current = null;
    verificationTaskIdRef.current = null;
    setVerificationTaskId(null);
    setVerificationStep("idle");
    setVerificationError(null);
    setVerificationResult(null);
    setVerificationResultType(null);
    setVerificationJobId(null);
    setRepos([]);
    setBranches([]);
    setCommits([]);
    setSelectedRepo("");
    setSelectedBranch("");
    setSelectedCommit(null);
    setLoadingRepos(false);
    setLoadingBranches(false);
    setLoadingCommits(false);
  };

  const loadCommits = async (taskId: string, repo: string, branch: string) => {
    if (!repo || !branch) return;
    setLoadingCommits(true);
    setCommits([]);
    setSelectedCommit(null);
    try {
      const payload: { repo: string; branch: string; author?: string } = {
        repo,
        branch,
      };
      if (profileUsername) {
        payload.author = profileUsername;
      }
      const data = await mobileApi.post<{ commits?: Commit[]; error?: string }>(
        "/edge/get-gitlab-commits",
        payload
      );
      if (verificationTaskIdRef.current !== taskId) return;
      if (data.error) throw new Error(data.error);
      setCommits(data.commits || []);
    } catch (error) {
      if (error instanceof SessionExpiredError) {
        handleAuthExpired();
        return;
      }
      setVerificationError("Не удалось загрузить коммиты");
    } finally {
      if (verificationTaskIdRef.current === taskId) {
        setLoadingCommits(false);
      }
    }
  };

  const loadBranches = async (taskId: string, repo: string) => {
    if (!repo) return;
    setLoadingBranches(true);
    setBranches([]);
    setSelectedBranch("");
    setCommits([]);
    setSelectedCommit(null);
    try {
      const data = await mobileApi.post<{ branches: { name: string }[]; error?: string }>(
        "/edge/get-gitlab-branches",
        { repo }
      );
      if (verificationTaskIdRef.current !== taskId) return;
      if (data.error) throw new Error(data.error);
      const branchNames = data.branches.map((branch) => branch.name);
      setBranches(branchNames);
      let nextBranch = "";
      if (branchNames.includes("main")) nextBranch = "main";
      else if (branchNames.includes("master")) nextBranch = "master";
      else if (branchNames.length > 0) nextBranch = branchNames[0];
      setSelectedBranch(nextBranch);
      if (nextBranch) {
        await loadCommits(taskId, repo, nextBranch);
      }
    } catch (error) {
      if (error instanceof SessionExpiredError) {
        handleAuthExpired();
        return;
      }
      setVerificationError("Не удалось загрузить ветки");
    } finally {
      if (verificationTaskIdRef.current === taskId) {
        setLoadingBranches(false);
      }
    }
  };

  const loadRepos = async (taskId: string) => {
    setLoadingRepos(true);
    setRepos([]);
    setSelectedRepo("");
    setBranches([]);
    setSelectedBranch("");
    setCommits([]);
    setSelectedCommit(null);
    try {
      const data = await mobileApi.post<{ repos: { full_name: string }[]; error?: string }>(
        "/edge/get-gitlab-repos",
        {}
      );
      if (verificationTaskIdRef.current !== taskId) return;
      if (data.error) throw new Error(data.error);
      const repoNames = data.repos.map((repo) => repo.full_name);
      setRepos(repoNames);
      const firstRepo = repoNames[0] || "";
      setSelectedRepo(firstRepo);
      if (firstRepo) {
        await loadBranches(taskId, firstRepo);
      }
    } catch (error) {
      if (error instanceof SessionExpiredError) {
        handleAuthExpired();
        return;
      }
      setVerificationError("Не удалось загрузить репозитории");
    } finally {
      if (verificationTaskIdRef.current === taskId) {
        setLoadingRepos(false);
      }
    }
  };

  const openVerification = async (task: Task) => {
    if (verificationTaskId === task.id) {
      closeVerification();
      return;
    }
    if (pollRef.current) {
      window.clearTimeout(pollRef.current);
      pollRef.current = null;
    }
    verificationParamsRef.current = null;
    verificationTaskIdRef.current = task.id;
    setVerificationTaskId(task.id);
    setVerificationStep("form");
    setVerificationError(null);
    setVerificationResult(null);
    setVerificationResultType(null);
    setVerificationJobId(null);
    setRepos([]);
    setBranches([]);
    setCommits([]);
    setSelectedRepo("");
    setSelectedBranch("");
    setSelectedCommit(null);
    setLoadingRepos(false);
    setLoadingBranches(false);
    setLoadingCommits(false);
    await loadRepos(task.id);
  };

  const handleRepoChange = async (taskId: string, repo: string) => {
    setSelectedRepo(repo);
    setVerificationError(null);
    if (repo) {
      await loadBranches(taskId, repo);
    }
  };

  const handleBranchChange = async (taskId: string, branch: string) => {
    setSelectedBranch(branch);
    setVerificationError(null);
    if (selectedRepo && branch) {
      await loadCommits(taskId, selectedRepo, branch);
    }
  };

  const pollVerificationStatus = async (jobId: string, task: Task, attempt = 0) => {
    if (verificationTaskIdRef.current !== task.id) return;
    if (attempt > 180) {
      setVerificationStep("result");
      setVerificationResultType("verification");
      setVerificationResult({
        passed: false,
        confidence: 0,
        feedback: "Проверка заняла слишком много времени",
        issues: [],
      });
      return;
    }

    try {
      const data = await mobileApi.post<any>("/edge/check-verification", { jobId });
      if (verificationTaskIdRef.current !== task.id) return;

      if (data.status === "completed") {
        const passed = Boolean(data.result?.passed);
        const result: VerificationResult = {
          passed,
          confidence: data.result?.confidence || 0,
          feedback: data.result?.feedback || "",
          issues: data.result?.issues || [],
        };
        setVerificationStep("result");
        setVerificationResultType("verification");
        setVerificationResult(result);
        setVerificationJobId(null);

        if (workspaceId) {
          try {
            if (passed && verificationParamsRef.current) {
              const params = verificationParamsRef.current;
              const updated = await mobileApi.post<Task>("/tasks/update", {
                workspace_uuid: workspaceId,
                task_id: task.id,
                patch: {
                  github_repo: params.repo,
                  commit_sha: params.commitSha,
                  branch: params.branch,
                  code_review_passed: true,
                  status: "completed",
                  completed_at: new Date().toISOString(),
                  last_ai_verification_at: new Date().toISOString(),
                  last_ai_verification_by: user?.sub,
                },
              });
              setTasks((prev) => prev.map((t) => (t.id === task.id ? updated : t)));
            } else {
              await mobileApi.post("/tasks/update", {
                workspace_uuid: workspaceId,
                task_id: task.id,
                patch: {
                  last_ai_verification_at: new Date().toISOString(),
                  last_ai_verification_by: user?.sub,
                },
              });
              setTasks((prev) =>
                prev.map((t) =>
                  t.id === task.id
                    ? { ...t, last_ai_verification_at: new Date().toISOString() }
                    : t
                )
              );
            }
          } catch (error) {
            if (error instanceof SessionExpiredError) {
              handleAuthExpired();
              return;
            }
          }
        }
        return;
      }

      if (data.status === "failed") {
        setVerificationStep("result");
        setVerificationResultType("verification");
        setVerificationResult({
          passed: false,
          confidence: 0,
          feedback: data.errorMessage || "Проверка не удалась",
          issues: [],
        });
        setVerificationJobId(null);
        return;
      }

      pollRef.current = window.setTimeout(() => {
        pollVerificationStatus(jobId, task, attempt + 1);
      }, 1000);
    } catch (error) {
      if (error instanceof SessionExpiredError) {
        handleAuthExpired();
        return;
      }
      setVerificationStep("result");
      setVerificationResultType("verification");
      setVerificationResult({
        passed: false,
        confidence: 0,
        feedback: error instanceof Error ? error.message : "Ошибка при получении результата",
        issues: [],
      });
      setVerificationJobId(null);
    }
  };

  const startVerification = async (task: Task) => {
    if (!selectedRepo || !selectedBranch || !selectedCommit) {
      setVerificationError("Выберите репозиторий, ветку и коммит");
      return;
    }

    const cooldown = checkCooldown(task.last_ai_verification_at);
    if (cooldown.blocked) {
      setVerificationStep("result");
      setVerificationResultType("cooldown");
      setVerificationResult({
        passed: false,
        confidence: 0,
        feedback: `Вы можете делать 1 AI запрос раз в 30 минут. Осталось ${cooldown.remainingMinutes} мин.`,
        issues: [],
      });
      return;
    }

    if (pollRef.current) {
      window.clearTimeout(pollRef.current);
      pollRef.current = null;
    }
    setVerificationStep("running");
    setVerificationError(null);
    setVerificationResult(null);
    setVerificationResultType(null);

    verificationParamsRef.current = {
      repo: selectedRepo,
      branch: selectedBranch,
      commitSha: selectedCommit,
    };

    try {
      const data = await mobileApi.post<{ jobId?: string; error?: string; detail?: string }>(
        "/edge/start-verification",
        {
          repo: selectedRepo,
          commitSha: selectedCommit,
          taskDescription: `${task.title}\n\n${task.description || "Нет описания"}`,
          taskId: task.id,
        }
      );

      if (data.error) throw new Error(data.error);
      if (data.detail) throw new Error(data.detail);
      if (!data.jobId) throw new Error("Не удалось запустить проверку");

      setVerificationJobId(data.jobId);
      pollVerificationStatus(data.jobId, task, 0);
    } catch (error) {
      if (error instanceof SessionExpiredError) {
        handleAuthExpired();
        return;
      }
      const message = error instanceof Error ? error.message : "Не удалось запустить проверку";
      setVerificationError(message);
      setVerificationStep("form");
    }
  };

  const restartVerification = () => {
    setVerificationStep("form");
    setVerificationResult(null);
    setVerificationResultType(null);
    setVerificationError(null);
  };

  const handleSignOut = () => {
    clearAuthTokens();
    setUser(null);
    setWorkspaceId(null);
    setTasks([]);
  };

  const handleLogin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAuthLoading(true);
    setAuthError(null);
    const form = event.currentTarget;
    const formData = new FormData(form);
    const email = String(formData.get("email") || "").trim();
    const password = String(formData.get("password") || "");

    try {
      const response = await mobileApi.post<TokenPair>("/auth/login", {
        email,
        password,
      });
      setAuthTokens(response.access_token, response.refresh_token);
      setUser(parseAccessToken());
      form.reset();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Ошибка входа";
      setAuthError(message);
    } finally {
      setAuthLoading(false);
    }
  };

  if (!user) {
    return (
      <div className="min-h-screen bg-background text-foreground">
        <div className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-4 py-8">
          <div className="rounded-lg border border-border bg-card p-6 shadow-lg">
            <div className="mb-6">
              <p className="text-sm text-muted-foreground">SwiftTask</p>
              <h1 className="mt-2 text-xl font-semibold">Вход</h1>
              <p className="text-sm text-muted-foreground">Только для исполнителей</p>
            </div>
            <form className="mt-6 space-y-4" onSubmit={handleLogin}>
              <div>
                <label className="text-xs text-muted-foreground">Email</label>
                <input
                  name="email"
                  type="email"
                  required
                  className="mt-2 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-ring"
                  placeholder="name@company.com"
                />
              </div>
              <div>
                <label className="text-xs text-muted-foreground">Пароль</label>
                <input
                  name="password"
                  type="password"
                  required
                  className="mt-2 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-ring"
                  placeholder="Введите пароль"
                />
              </div>
              {authError && (
                <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive-foreground">
                  {authError}
                </div>
              )}
              <button
                type="submit"
                className="w-full rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition hover:bg-primary/90 disabled:opacity-60"
                disabled={authLoading}
              >
                {authLoading ? "Входим..." : "Войти"}
              </button>
            </form>
          </div>
        </div>
      </div>
    );
  }

  if (isAdmin) {
    return (
      <div className="min-h-screen bg-background text-foreground">
        <div className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-4 py-8">
          <div className="rounded-lg border border-border bg-card p-6 text-center shadow-lg">
            <p className="text-sm text-muted-foreground">SwiftTask</p>
            <h1 className="mt-4 text-base font-semibold">
              Администраторы должны заходить только через компьютер
            </h1>
            <button
              onClick={handleSignOut}
              className="mt-6 w-full rounded-md border border-border bg-background px-4 py-2 text-sm font-semibold text-foreground transition hover:bg-muted/60"
            >
              Выйти
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="mx-auto flex min-h-screen max-w-md flex-col px-4 pb-8 pt-6">
        <header className="mb-4 flex items-center justify-between">
          <div>
            <p className="text-sm text-muted-foreground">SwiftTask</p>
            <h1 className="mt-1 text-2xl font-semibold">Мои задачи</h1>
          </div>
          <button
            onClick={handleSignOut}
            className="rounded-md border border-border bg-background px-3 py-2 text-xs font-semibold text-foreground transition hover:bg-muted/60"
          >
            Выйти
          </button>
        </header>

        <div className="mb-4 flex items-center justify-between text-xs text-muted-foreground">
          <span>Всего задач: {tasks.length}</span>
          <button
            onClick={loadTasks}
            className="rounded-md border border-border bg-background px-3 py-1 text-xs font-semibold text-foreground transition hover:bg-muted/60 disabled:opacity-50"
            disabled={tasksLoading}
          >
            {tasksLoading ? "Обновляем..." : "Обновить"}
          </button>
        </div>

        {tasksError && (
          <div className="mb-4 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive-foreground">
            {tasksError}
          </div>
        )}

        {tasksLoading && tasks.length === 0 ? (
          <div className="rounded-md border border-border bg-card p-6 text-center text-sm text-muted-foreground">
            Загрузка задач...
          </div>
        ) : null}

        {!tasksLoading && tasks.length === 0 ? (
          <div className="rounded-md border border-border bg-card p-6 text-center text-sm text-muted-foreground">
            Активных задач пока нет.
          </div>
        ) : null}

        <div className="space-y-4">
          {tasks.map((task, index) => {
            const isCompleted = task.status === "completed";
            const isVerificationOpen = verificationTaskId === task.id;
            const isVerificationRunning =
              isVerificationOpen && verificationStep === "running";
            const isVerificationForm =
              isVerificationOpen && verificationStep === "form";
            const isVerificationResult =
              isVerificationOpen && verificationStep === "result";
            return (
              <div
                key={task.id}
                className="rounded-lg border border-border bg-card p-4 shadow-sm animate-fade-in"
                style={{ animationDelay: `${index * 40}ms` }}
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold">{task.title}</h2>
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-2">
                  <div className="rounded-md border border-border/60 bg-muted/30 p-2">
                    <p className="text-xs text-muted-foreground">Статус</p>
                    <span
                      className={`mt-1 inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-semibold ${getStatusColor(task.status)}`}
                    >
                      {getStatusIcon(task.status)}
                      {getStatusText(task.status)}
                    </span>
                  </div>
                  <div className="rounded-md border border-border/60 bg-muted/30 p-2">
                    <p className="text-xs text-muted-foreground">Приоритет</p>
                    <span
                      className={`mt-1 inline-flex items-center gap-1 text-[11px] font-semibold ${getPriorityColor(task.priority)}`}
                    >
                      <AlertTriangle className="h-3.5 w-3.5" />
                      {task.priority} ({getPriorityText(task.priority)})
                    </span>
                  </div>
                </div>

                {task.deadline && (
                  <div
                    className={`mt-3 flex items-center gap-1 text-xs ${getDeadlineColor(
                      task.deadline,
                      task.status
                    )}`}
                  >
                    <CalendarDays className="h-3.5 w-3.5" />
                    <span>
                      До:{" "}
                      {new Date(task.deadline).toLocaleString("ru-RU", {
                        year: "numeric",
                        month: "2-digit",
                        day: "2-digit",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                      {isOverdue(task.deadline) && task.status !== "completed"
                        ? " (просрочено)"
                        : ""}
                    </span>
                  </div>
                )}

                <div className="mt-3 rounded-md border border-border/60 bg-muted/30 p-3">
                  <MarkdownContent
                    content={task.description?.trim() || "Описание отсутствует."}
                  />
                </div>

                {isVerificationOpen && (
                  <div className="mt-3 rounded-md border border-border bg-background p-3 space-y-3">
                    {isVerificationForm && (
                      <div className="space-y-3">
                        <p className="text-xs text-muted-foreground">
                          Чтобы сдать задачу, выберите репозиторий, ветку и коммит —
                          AI проверит выполнение.
                        </p>
                        <div>
                          <label className="text-xs text-muted-foreground">
                            Репозиторий
                          </label>
                          <select
                            value={selectedRepo}
                            onChange={(event) =>
                              handleRepoChange(task.id, event.target.value)
                            }
                            disabled={loadingRepos}
                            className="mt-2 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-ring"
                          >
                            <option value="" disabled>
                              {loadingRepos ? "Загрузка..." : "Выберите репозиторий"}
                            </option>
                            {repos.map((repo) => (
                              <option key={repo} value={repo}>
                                {repo}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="text-xs text-muted-foreground">Ветка</label>
                          <select
                            value={selectedBranch}
                            onChange={(event) =>
                              handleBranchChange(task.id, event.target.value)
                            }
                            disabled={loadingBranches || !selectedRepo}
                            className="mt-2 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-ring"
                          >
                            <option value="" disabled>
                              {loadingBranches ? "Загрузка..." : "Выберите ветку"}
                            </option>
                            {branches.map((branch) => (
                              <option key={branch} value={branch}>
                                {branch}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <div className="flex items-center justify-between">
                            <label className="text-xs text-muted-foreground">
                              Коммит
                            </label>
                            {loadingCommits && (
                              <span className="text-[11px] text-muted-foreground">
                                Загрузка...
                              </span>
                            )}
                          </div>
                          <div className="mt-2 max-h-40 space-y-2 overflow-y-auto pr-1">
                            {!loadingCommits && commits.length === 0 && (
                              <div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                                Коммиты не найдены
                              </div>
                            )}
                            {commits.map((commit) => {
                              const isSelected = selectedCommit === commit.sha;
                              return (
                                <button
                                  key={commit.sha}
                                  type="button"
                                  onClick={() => setSelectedCommit(commit.sha)}
                                  className={`w-full rounded-md border px-3 py-2 text-left text-xs transition ${
                                    isSelected
                                      ? "border-primary bg-primary/10"
                                      : "border-border bg-background hover:bg-muted/30"
                                  }`}
                                >
                                  <p className="font-semibold text-foreground">
                                    {commit.message}
                                  </p>
                                  <p className="mt-1 text-[11px] text-muted-foreground">
                                    {commit.sha.slice(0, 7)} • {commit.author} •{" "}
                                    {new Date(commit.date).toLocaleDateString("ru-RU")}
                                  </p>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {verificationError && (
                          <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground">
                            {verificationError}
                          </div>
                        )}

                        <button
                          onClick={() => startVerification(task)}
                          disabled={
                            !selectedRepo ||
                            !selectedBranch ||
                            !selectedCommit ||
                            loadingRepos ||
                            loadingBranches ||
                            loadingCommits
                          }
                          className="w-full rounded-md bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground transition hover:bg-primary/90 disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground"
                        >
                          Начать проверку
                        </button>
                      </div>
                    )}

                    {isVerificationRunning && (
                      <div className="flex flex-col items-center gap-2 text-sm text-muted-foreground">
                        <Loader2 className="h-5 w-5 animate-spin text-primary" />
                        <span>AI проверяет ваш коммит...</span>
                      </div>
                    )}

                    {isVerificationResult && verificationResult && (
                      <div className="space-y-3">
                        <div className="flex items-center gap-2">
                          {verificationResult.passed ? (
                            <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                          ) : (
                            <XCircle className="h-5 w-5 text-red-400" />
                          )}
                          <span className="text-sm font-semibold">
                            {verificationResult.passed
                              ? "Проверка пройдена"
                              : "Проверка не пройдена"}
                          </span>
                        </div>

                        {verificationResult.confidence > 0 && (
                          <p className="text-xs text-muted-foreground">
                            Уверенность: {verificationResult.confidence}%
                          </p>
                        )}

                        {verificationResult.feedback && (
                          <div className="rounded-md border border-border bg-card p-2 text-xs text-foreground whitespace-pre-wrap">
                            {verificationResult.feedback}
                          </div>
                        )}

                        {verificationResult.issues.length > 0 && (
                          <div className="rounded-md border border-border bg-muted/30 p-2 text-xs text-foreground">
                            <p className="font-semibold mb-1">Замечания:</p>
                            <ul className="space-y-1">
                              {verificationResult.issues.map((issue, idx) => (
                                <li key={`${issue}-${idx}`}>• {issue}</li>
                              ))}
                            </ul>
                          </div>
                        )}

                        <div className="flex gap-2">
                          {!verificationResult.passed &&
                            verificationResultType !== "cooldown" && (
                              <button
                                onClick={restartVerification}
                                className="flex-1 rounded-md border border-border bg-background px-3 py-2 text-xs font-semibold text-foreground transition hover:bg-muted/60"
                              >
                                Повторить
                              </button>
                            )}
                          <button
                            onClick={closeVerification}
                            className="flex-1 rounded-md bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground transition hover:bg-primary/90"
                          >
                            Закрыть
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <div className="mt-4 flex items-center justify-end">
                  <button
                    onClick={() => openVerification(task)}
                    disabled={isCompleted || isVerificationRunning}
                    className="rounded-md bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground transition hover:bg-primary/90 disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground"
                  >
                    {isCompleted
                      ? "Сдано"
                      : isVerificationRunning
                      ? "Проверяем..."
                      : isVerificationOpen
                      ? "Скрыть"
                      : "Сдать"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export default MobileApp;
