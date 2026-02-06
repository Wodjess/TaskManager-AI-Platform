import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  CalendarDays,
  CheckCircle2,
  Clock,
  Loader2,
  Play,
  Search,
  Upload,
  X as XIcon,
  XCircle,
} from "lucide-react";
import {
  AccessTokenPayload,
  clearAuthTokens,
  getAccessToken,
  parseAccessToken,
  setAuthTokens,
} from "@/integrations/api/client";
import { mobileApi, SessionExpiredError, type ApiError } from "./mobileApi";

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

interface ToolLogEntry {
  tool: string;
  args?: Record<string, any>;
  status: "running" | "completed";
  timestamp: string;
}

interface CriteriaItem {
  id: string;
  requirement: "must" | "optional";
  text: string;
}

interface FileFinderResult {
  passed: boolean;
  confidence: number;
  reasoning: string;
  filesFound: Array<string | Record<string, any>>;
  isRateLimit?: boolean;
  type: "file-finder" | "cooldown";
}

interface FileUploadResult {
  passed: boolean;
  confidence: number;
  feedback: string;
  commitSha?: string;
  repo?: string;
  type: "file-upload" | "cooldown";
}

type SubmissionMethod = "ai" | "manual" | "upload";

const CURRENT_WORKSPACE_KEY = "current_workspace_id";
const RAW_API_URL = import.meta.env.VITE_API_URL || "https://dev.swifttask.ru/api/v1";
const API_URL = RAW_API_URL.replace(/^['"]+|['"]+$/g, "");
const MAX_UPLOAD_FILES = 10;
const MAX_UPLOAD_FILE_SIZE = 50 * 1024 * 1024;

const normalizeCriteria = (raw: unknown): CriteriaItem[] => {
  if (!Array.isArray(raw)) return [];
  const normalized = raw
    .map((item, index) => {
      if (!item || typeof item !== "object") return null;
      const record = item as Record<string, any>;
      const text = typeof record.text === "string" ? record.text.trim() : "";
      if (!text) return null;
      const idRaw = typeof record.id === "string" ? record.id.trim() : "";
      const requirement =
        record.requirement === "optional" ? "optional" : "must";
      return {
        id: idRaw || `C${index + 1}`,
        requirement,
        text,
      };
    })
    .filter(Boolean) as CriteriaItem[];
  return normalized;
};

const getTelegramInitData = () => {
  const telegram = (window as any).Telegram;
  if (telegram?.WebApp?.ready) {
    try {
      telegram.WebApp.ready();
    } catch {
      // ignore
    }
  }

  const initData =
    typeof telegram?.WebApp?.initData === "string" ? telegram.WebApp.initData : "";
  if (initData) {
    return initData;
  }

  const params = new URLSearchParams(window.location.search);
  let urlInitData = params.get("tgWebAppData");
  if (!urlInitData && window.location.hash) {
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    urlInitData = hashParams.get("tgWebAppData") || "";
  }
  if (!urlInitData) {
    return "";
  }

  const url = new URL(window.location.href);
  url.searchParams.delete("tgWebAppData");
  if (url.hash) {
    const hashParams = new URLSearchParams(url.hash.replace(/^#/, ""));
    hashParams.delete("tgWebAppData");
    const nextHash = hashParams.toString();
    url.hash = nextHash ? `#${nextHash}` : "";
  }
  window.history.replaceState({}, document.title, `${url.pathname}${url.search}${url.hash}`);
  return urlInitData;
};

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
      return "text-emerald-400 dark:text-emerald-300";
    case "in_progress":
      return "text-blue-400 dark:text-blue-300";
    default:
      return "text-slate-400 dark:text-slate-300";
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

const formatFileSize = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const formatFoundFile = (file: string | Record<string, any>) => {
  if (typeof file === "string") return file;
  const path =
    file.path ||
    file.file_path ||
    file.file ||
    file.filename ||
    file.name;
  return path ? String(path) : JSON.stringify(file);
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
  const [telegramAuthAttempted, setTelegramAuthAttempted] = useState(false);
  const [statusUpdatingTaskId, setStatusUpdatingTaskId] = useState<string | null>(null);
  const [profileUsername, setProfileUsername] = useState<string | null>(null);

  const [submissionTaskId, setSubmissionTaskId] = useState<string | null>(null);
  const [submissionTaskSnapshot, setSubmissionTaskSnapshot] = useState<Task | null>(null);
  const [submissionMethod, setSubmissionMethod] = useState<SubmissionMethod | null>(null);

  const [verificationStep, setVerificationStep] = useState<
    "idle" | "form" | "running" | "result"
  >("idle");
  const [verificationError, setVerificationError] = useState<string | null>(null);
  const [verificationResult, setVerificationResult] =
    useState<VerificationResult | null>(null);
  const [verificationResultType, setVerificationResultType] = useState<
    "cooldown" | "verification" | null
  >(null);
  const [repos, setRepos] = useState<string[]>([]);
  const [branches, setBranches] = useState<string[]>([]);
  const [commits, setCommits] = useState<Commit[]>([]);
  const [selectedRepo, setSelectedRepo] = useState("");
  const [selectedBranch, setSelectedBranch] = useState("");
  const [selectedCommit, setSelectedCommit] = useState<string | null>(null);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [loadingBranches, setLoadingBranches] = useState(false);
  const [loadingCommits, setLoadingCommits] = useState(false);
  const [aiFinding, setAiFinding] = useState(false);
  const [aiToolLog, setAiToolLog] = useState<ToolLogEntry[]>([]);
  const [aiResult, setAiResult] = useState<FileFinderResult | null>(null);
  const [aiPhase1Complete, setAiPhase1Complete] = useState(false);
  const [aiCriteria, setAiCriteria] = useState<CriteriaItem[]>([]);
  const [uploadedFiles, setUploadedFiles] = useState<File[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadResult, setUploadResult] = useState<FileUploadResult | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const verificationParamsRef = useRef<{
    repo: string;
    branch: string;
    commitSha: string;
  } | null>(null);
  const verificationTaskIdRef = useRef<string | null>(null);
  const pollRef = useRef<number | null>(null);
  const fileFinderPollRef = useRef<number | null>(null);
  const uploadPollRef = useRef<number | null>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);

  const isAdmin = useMemo(() => isAdminPayload(user), [user]);
  const activeTask = useMemo(() => {
    if (!submissionTaskId) return null;
    return tasks.find((task) => task.id === submissionTaskId) ?? submissionTaskSnapshot;
  }, [submissionTaskId, submissionTaskSnapshot, tasks]);
  const visibleTasks = useMemo(
    () => tasks.filter((task) => task.status !== "completed"),
    [tasks]
  );

  const loadingMessage = useMemo(() => {
    if (authLoading && telegramAuthAttempted) {
      return "Авторизуемся через Telegram...";
    }
    if (user && !isAdmin && !workspaceId) {
      return "Загружаем рабочее пространство...";
    }
    return "Загружаем задачи...";
  }, [authLoading, telegramAuthAttempted, user, isAdmin, workspaceId]);

  const showAppLoader =
    (authLoading && telegramAuthAttempted) ||
    (user && !isAdmin && !tasksError && (!workspaceId || (tasksLoading && tasks.length === 0)));

  const handleAuthExpired = useCallback(() => {
    clearAuthTokens();
    setUser(null);
    setWorkspaceId(null);
    setTasks([]);
    setSubmissionTaskId(null);
    setSubmissionTaskSnapshot(null);
    setSubmissionMethod(null);
    setVerificationStep("idle");
    setVerificationError(null);
    setVerificationResult(null);
    setVerificationResultType(null);
    setRepos([]);
    setBranches([]);
    setCommits([]);
    setSelectedRepo("");
    setSelectedBranch("");
    setSelectedCommit(null);
    setLoadingRepos(false);
    setLoadingBranches(false);
    setLoadingCommits(false);
    setAiFinding(false);
    setAiToolLog([]);
    setAiResult(null);
    setAiPhase1Complete(false);
    setAiCriteria([]);
    setUploadedFiles([]);
    setIsUploading(false);
    setUploadResult(null);
    setUploadError(null);
    verificationParamsRef.current = null;
    verificationTaskIdRef.current = null;
    if (pollRef.current) {
      window.clearTimeout(pollRef.current);
      pollRef.current = null;
    }
    if (fileFinderPollRef.current) {
      window.clearTimeout(fileFinderPollRef.current);
      fileFinderPollRef.current = null;
    }
    if (uploadPollRef.current) {
      window.clearTimeout(uploadPollRef.current);
      uploadPollRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (aiToolLog.length === 0) return;
    const boundaryEntry = [...aiToolLog]
      .reverse()
      .find(
        (entry) =>
          entry.status === "completed" &&
          (entry.tool === "submit_files_for_verification" ||
            entry.tool === "request_phase1_retry")
      );
    if (!boundaryEntry) return;

    if (boundaryEntry.tool === "request_phase1_retry") {
      if (aiPhase1Complete) {
        setAiPhase1Complete(false);
      }
      if (aiCriteria.length > 0) {
        setAiCriteria([]);
      }
      return;
    }

    if (!aiPhase1Complete) {
      setAiPhase1Complete(true);
    }
    const normalized = normalizeCriteria(boundaryEntry.args?.criteria);
    if (normalized.length === 0) return;
    setAiCriteria((prev) => {
      if (
        prev.length === normalized.length &&
        prev.every(
          (item, index) =>
            item.id === normalized[index]?.id &&
            item.text === normalized[index]?.text &&
            item.requirement === normalized[index]?.requirement
        )
      ) {
        return prev;
      }
      return normalized;
    });
  }, [aiToolLog, aiPhase1Complete, aiCriteria.length]);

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
    if (user || telegramAuthAttempted) return;
    const initData = getTelegramInitData();
    if (!initData) return;

    setTelegramAuthAttempted(true);
    setAuthLoading(true);
    setAuthError(null);

    (async () => {
      try {
        const response = await mobileApi.post<TokenPair>("/auth/telegram-webapp", {
          init_data: initData,
        });
        setAuthTokens(response.access_token, response.refresh_token);
        setUser(parseAccessToken());
      } catch (error) {
        const message =
          error instanceof SessionExpiredError
            ? "Не удалось автоматически авторизоваться через Telegram. Войдите вручную."
            : error instanceof Error
              ? error.message
              : "Не удалось автоматически авторизоваться через Telegram";
        setAuthError(message);
      } finally {
        setAuthLoading(false);
      }
    })();
  }, [user, telegramAuthAttempted]);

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
      if (fileFinderPollRef.current) {
        window.clearTimeout(fileFinderPollRef.current);
      }
      if (uploadPollRef.current) {
        window.clearTimeout(uploadPollRef.current);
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
    setVerificationStep("idle");
    setVerificationError(null);
    setVerificationResult(null);
    setVerificationResultType(null);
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

  const resetFileFinderState = () => {
    if (fileFinderPollRef.current) {
      window.clearTimeout(fileFinderPollRef.current);
      fileFinderPollRef.current = null;
    }
    setAiFinding(false);
    setAiToolLog([]);
    setAiResult(null);
    setAiPhase1Complete(false);
    setAiCriteria([]);
  };

  const resetUploadState = () => {
    if (uploadPollRef.current) {
      window.clearTimeout(uploadPollRef.current);
      uploadPollRef.current = null;
    }
    setUploadedFiles([]);
    setIsUploading(false);
    setUploadResult(null);
    setUploadError(null);
  };

  const closeSubmission = () => {
    closeVerification();
    resetFileFinderState();
    resetUploadState();
    setSubmissionMethod(null);
    setSubmissionTaskId(null);
    setSubmissionTaskSnapshot(null);
  };

  const openSubmission = (task: Task) => {
    if (task.status === "pending") {
      setTasksError("Сначала примите задачу, затем сдайте её.");
      return;
    }
    closeVerification();
    resetFileFinderState();
    resetUploadState();
    verificationTaskIdRef.current = task.id;
    setSubmissionTaskId(task.id);
    setSubmissionTaskSnapshot(task);
    setSubmissionMethod(null);
  };

  const backToMethodSelection = () => {
    closeVerification();
    resetFileFinderState();
    resetUploadState();
    setSubmissionMethod(null);
    if (submissionTaskId) {
      verificationTaskIdRef.current = submissionTaskId;
    }
  };

  const updateTaskStatus = async (task: Task, newStatus: TaskStatus) => {
    if (!workspaceId) return null;
    setStatusUpdatingTaskId(task.id);
    try {
      const patch: Record<string, any> = { status: newStatus };
      patch.completed_at = newStatus === "completed" ? new Date().toISOString() : null;
      const updated = await mobileApi.post<Task>("/tasks/update", {
        workspace_uuid: workspaceId,
        task_id: task.id,
        patch,
      });
      setTasks((prev) => prev.map((t) => (t.id === task.id ? updated : t)));
      if (submissionTaskId === task.id) {
        setSubmissionTaskSnapshot(updated);
      }
      setTasksError(null);
      return updated;
    } catch (error) {
      if (error instanceof SessionExpiredError) {
        handleAuthExpired();
        return null;
      }
      const message =
        error instanceof Error ? error.message : "Не удалось обновить статус задачи";
      setTasksError(message);
      return null;
    } finally {
      setStatusUpdatingTaskId(null);
    }
  };

  const handleAcceptTask = async (task: Task) => {
    await updateTaskStatus(task, "in_progress");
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
    if (pollRef.current) {
      window.clearTimeout(pollRef.current);
      pollRef.current = null;
    }
    verificationParamsRef.current = null;
    verificationTaskIdRef.current = task.id;
    setVerificationStep("form");
    setVerificationError(null);
    setVerificationResult(null);
    setVerificationResultType(null);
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

  const startFileFinder = async (task: Task) => {
    const cooldown = checkCooldown(task.last_ai_verification_at);
    if (cooldown.blocked) {
      setAiFinding(false);
      setAiPhase1Complete(false);
      setAiCriteria([]);
      setAiResult({
        passed: false,
        confidence: 0,
        reasoning: `Вы можете делать 1 AI запрос раз в 30 минут. Осталось ${cooldown.remainingMinutes} мин.`,
        filesFound: [],
        type: "cooldown",
      });
      return;
    }

    if (fileFinderPollRef.current) {
      window.clearTimeout(fileFinderPollRef.current);
      fileFinderPollRef.current = null;
    }

    verificationTaskIdRef.current = task.id;
    setAiFinding(true);
    setAiToolLog([]);
    setAiResult(null);
    setAiPhase1Complete(false);
    setAiCriteria([]);

    try {
      const data = await mobileApi.post<{ jobId?: string; error?: string; detail?: string; resumed?: boolean }>(
        "/edge/start-file-finder",
        {
          taskId: task.id,
          taskDescription: `${task.title}\n\n${task.description || "Нет описания"}`,
        }
      );

      if (data.error) throw new Error(data.error);
      if (data.detail) throw new Error(data.detail);
      if (!data.jobId) throw new Error("Не удалось запустить поиск");

      pollFileFinderStatus(data.jobId, task, 0);
    } catch (error) {
      if (error instanceof SessionExpiredError) {
        handleAuthExpired();
        return;
      }
      const apiError = error as ApiError;
      if (apiError?.status === 429) {
        const minutesMatch = apiError.message.match(/wait (\d+) minutes/);
        const remainingMinutes = minutesMatch ? parseInt(minutesMatch[1], 10) : 30;
        setAiResult({
          passed: false,
          confidence: 0,
          reasoning: `Вы можете делать 1 AI запрос раз в 30 минут. Осталось ${remainingMinutes} мин.`,
          filesFound: [],
          type: "cooldown",
        });
        setAiFinding(false);
        return;
      }
      setAiFinding(false);
      setAiResult({
        passed: false,
        confidence: 0,
        reasoning:
          error instanceof Error ? error.message : "Не удалось запустить поиск файлов",
        filesFound: [],
        type: "file-finder",
      });
    }
  };

  const pollFileFinderStatus = async (jobId: string, task: Task, attempt = 0) => {
    if (verificationTaskIdRef.current !== task.id) return;
    if (attempt > 1500) {
      setAiFinding(false);
      setAiResult({
        passed: false,
        confidence: 0,
        reasoning:
          "Поиск файлов занял слишком много времени. Попробуйте другой способ сдачи.",
        filesFound: [],
        type: "file-finder",
      });
      return;
    }

    try {
      const data = await mobileApi.post<any>("/edge/check-file-finder", { jobId });
      if (verificationTaskIdRef.current !== task.id) return;

      if (data.toolLog || data.tool_log) {
        setAiToolLog(data.toolLog || data.tool_log);
      }

      if (data.status === "completed") {
        const confidence = data.result?.confidence || 0;
        const filesFound = data.result?.filesFound || [];
        const commitsChecked = data.result?.commitsChecked || [];
        const passed =
          data.result?.passed ??
          (confidence >= 75 &&
            (filesFound.length > 0 || commitsChecked.length > 0));
        setAiFinding(false);
        setAiResult({
          passed,
          confidence,
          reasoning: data.result?.reasoning || "",
          filesFound,
          type: "file-finder",
        });
        await loadTasks();
        return;
      }

      if (data.status === "failed") {
        const errorMessage =
          data.errorMessage || "Не удалось выполнить поиск файлов";
        setAiFinding(false);
        setAiResult({
          passed: false,
          confidence: 0,
          reasoning: errorMessage,
          filesFound: [],
          type: "file-finder",
          isRateLimit: errorMessage.includes("rate limit"),
        });
        return;
      }

      fileFinderPollRef.current = window.setTimeout(() => {
        pollFileFinderStatus(jobId, task, attempt + 1);
      }, 1000);
    } catch (error) {
      if (error instanceof SessionExpiredError) {
        handleAuthExpired();
        return;
      }
      setAiFinding(false);
      setAiResult({
        passed: false,
        confidence: 0,
        reasoning: error instanceof Error ? error.message : "Ошибка при получении результата",
        filesFound: [],
        type: "file-finder",
      });
    }
  };

  const handleFileSelect = useCallback((files: FileList | null) => {
    if (!files) return;
    setUploadError(null);

    const newFiles: File[] = [];
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      if (file.size > MAX_UPLOAD_FILE_SIZE) {
        setUploadError(`${file.name} превышает лимит в 50MB`);
        continue;
      }
      if (uploadedFiles.length + newFiles.length >= MAX_UPLOAD_FILES) {
        setUploadError(`Максимум ${MAX_UPLOAD_FILES} файлов`);
        break;
      }
      if (uploadedFiles.some((existing) => existing.name === file.name && existing.size === file.size)) {
        continue;
      }
      newFiles.push(file);
    }

    if (newFiles.length > 0) {
      setUploadedFiles((prev) => [...prev, ...newFiles]);
    }
  }, [uploadedFiles]);

  const removeUploadedFile = useCallback((index: number) => {
    setUploadedFiles((prev) => prev.filter((_, idx) => idx !== index));
  }, []);

  const startFileUpload = async (task: Task) => {
    const cooldown = checkCooldown(task.last_ai_verification_at);
    if (cooldown.blocked) {
      setUploadResult({
        passed: false,
        confidence: 0,
        feedback: `Вы можете делать 1 AI запрос раз в 30 минут. Осталось ${cooldown.remainingMinutes} мин.`,
        type: "cooldown",
      });
      return;
    }

    if (uploadedFiles.length === 0) {
      setUploadError("Выберите хотя бы один файл для проверки");
      return;
    }

    if (uploadPollRef.current) {
      window.clearTimeout(uploadPollRef.current);
      uploadPollRef.current = null;
    }

    verificationTaskIdRef.current = task.id;
    setIsUploading(true);
    setUploadError(null);
    setUploadResult(null);

    try {
      const formData = new FormData();
      formData.append("task_id", task.id);
      formData.append("task_description", `${task.title}\n\n${task.description || "Нет описания"}`);
      uploadedFiles.forEach((file) => {
        formData.append("files", file);
      });

      const token = getAccessToken();
      const response = await fetch(`${API_URL}/edge/start-file-upload`, {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        body: formData,
      });

      if (response.status === 401 || response.status === 403) {
        handleAuthExpired();
        setIsUploading(false);
        return;
      }

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        if (response.status === 429) {
          const remaining = errorData.detail?.match(/(\d+) minutes/)?.[1] || 30;
          setUploadResult({
            passed: false,
            confidence: 0,
            feedback: `Вы можете делать 1 AI запрос раз в 30 минут. Осталось ${remaining} мин.`,
            type: "cooldown",
          });
          setIsUploading(false);
          return;
        }
        throw new Error(errorData.detail || "Не удалось загрузить файлы");
      }

      const data = await response.json();
      if (!data.jobId) {
        throw new Error("Не удалось запустить проверку файлов");
      }
      pollFileUploadStatus(data.jobId, task, 0);
    } catch (error) {
      if (error instanceof SessionExpiredError) {
        handleAuthExpired();
        return;
      }
      setIsUploading(false);
      setUploadError(error instanceof Error ? error.message : "Не удалось загрузить файлы");
    }
  };

  const pollFileUploadStatus = async (jobId: string, task: Task, attempt = 0) => {
    if (verificationTaskIdRef.current !== task.id) return;
    if (attempt > 900) {
      setIsUploading(false);
      setUploadResult({
        passed: false,
        confidence: 0,
        feedback: "Проверка файлов заняла слишком много времени",
        type: "file-upload",
      });
      return;
    }

    try {
      const data = await mobileApi.post<any>("/edge/check-file-upload", { jobId });
      if (verificationTaskIdRef.current !== task.id) return;

      if (data.status === "completed") {
        setIsUploading(false);
        const passed = Boolean(data.result?.passed);
        setUploadResult({
          passed,
          confidence: data.result?.confidence || 0,
          feedback: data.result?.feedback || "",
          commitSha: data.result?.commitSha,
          repo: data.result?.repo,
          type: "file-upload",
        });
        await loadTasks();
        return;
      }

      if (data.status === "failed") {
        setIsUploading(false);
        setUploadResult({
          passed: false,
          confidence: 0,
          feedback: data.errorMessage || "Не удалось проверить файлы",
          type: "file-upload",
        });
        return;
      }

      uploadPollRef.current = window.setTimeout(() => {
        pollFileUploadStatus(jobId, task, attempt + 1);
      }, 1000);
    } catch (error) {
      if (error instanceof SessionExpiredError) {
        handleAuthExpired();
        return;
      }
      setIsUploading(false);
      setUploadResult({
        passed: false,
        confidence: 0,
        feedback: error instanceof Error ? error.message : "Ошибка при проверке",
        type: "file-upload",
      });
    }
  };

  const handleSelectManual = async (task: Task) => {
    resetFileFinderState();
    resetUploadState();
    setSubmissionMethod("manual");
    await openVerification(task);
  };

  const handleSelectAI = async (task: Task) => {
    closeVerification();
    resetUploadState();
    setSubmissionMethod("ai");
    await startFileFinder(task);
  };

  const handleSelectUpload = () => {
    closeVerification();
    resetFileFinderState();
    setSubmissionMethod("upload");
  };

  const handleSignOut = () => {
    closeSubmission();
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

  if (showAppLoader) {
    return (
      <div className="min-h-screen bg-background text-foreground">
        <div className="mx-auto flex min-h-screen max-w-sm flex-col items-center justify-center px-4 py-8 text-center">
          <div className="w-full rounded-lg border border-border bg-card p-6 shadow-lg">
            <div className="mx-auto flex flex-col items-center gap-2">
              <Loader2 className="h-6 w-6 animate-spin text-primary" />
              <p className="text-sm font-semibold">SwiftTask</p>
              <p className="text-xs text-muted-foreground">{loadingMessage}</p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-background text-foreground">
        <div className="mx-auto flex min-h-screen max-w-sm flex-col justify-center px-4 py-8">
          <div className="rounded-lg border border-border bg-card p-6 shadow-lg">
            <div className="mb-6">
              <h1 className="mt-2 text-xl font-semibold">Вход</h1>
              <p className="text-sm text-muted-foreground">Только для исполнителей</p>
              {authLoading && telegramAuthAttempted && (
                <p className="mt-2 text-xs text-muted-foreground">
                  Пробуем авторизоваться через Telegram…
                </p>
              )}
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
            <h1 className="mt-1 text-2xl font-semibold">Мои задачи</h1>
          </div>
          <button
            onClick={handleSignOut}
            className="rounded-md border border-border bg-background px-3 py-2 text-xs font-semibold text-foreground transition hover:bg-muted/60"
          >
            Выйти
          </button>
        </header>

        <div className="mb-2" />

        {tasksError && (
          <div className="mb-4 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive-foreground">
            {tasksError}
          </div>
        )}

        {tasksLoading && visibleTasks.length === 0 ? (
          <div className="rounded-md border border-border bg-card p-6 text-center text-sm text-muted-foreground">
            Загрузка задач...
          </div>
        ) : null}

        {!tasksLoading && visibleTasks.length === 0 ? (
          <div className="rounded-md border border-border bg-card p-6 text-center text-sm text-muted-foreground">
            Активных задач пока нет.
          </div>
        ) : null}

        <div className="space-y-4">
          {visibleTasks.map((task, index) => {
            const isCompleted = task.status === "completed";
            const isActiveSubmission = submissionTaskId === task.id;
            const isManualRunning =
              isActiveSubmission &&
              submissionMethod === "manual" &&
              verificationStep === "running";
            const isAiRunning =
              isActiveSubmission && submissionMethod === "ai" && aiFinding;
            const isUploadRunning =
              isActiveSubmission && submissionMethod === "upload" && isUploading;
            const isSubmissionRunning = isManualRunning || isAiRunning || isUploadRunning;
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
                    <span className={`mt-1 inline-flex items-center gap-1 text-[11px] font-semibold ${getStatusColor(task.status)}`}>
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

                <div className="mt-4 flex items-center justify-end gap-2">
                  {task.status === "pending" ? (
                    <button
                      onClick={() => handleAcceptTask(task)}
                      disabled={isSubmissionRunning || statusUpdatingTaskId === task.id}
                      className="rounded-md bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground transition hover:bg-primary/90 disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground"
                    >
                      {statusUpdatingTaskId === task.id ? "Принимаем..." : "Принять"}
                    </button>
                  ) : (
                    <button
                      onClick={() =>
                        isActiveSubmission ? closeSubmission() : openSubmission(task)
                      }
                      disabled={isCompleted || isSubmissionRunning}
                      className="rounded-md bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground transition hover:bg-primary/90 disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground"
                    >
                      {isCompleted
                        ? "Сдано"
                        : isSubmissionRunning
                        ? "Проверяем..."
                        : isActiveSubmission
                        ? "Скрыть"
                        : "Сдать"}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {activeTask && (
          <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
            <div
              className="absolute inset-0 bg-black/50"
              onClick={closeSubmission}
            />
            <div className="relative z-10 w-full max-w-md rounded-t-2xl bg-background p-4 pb-6 shadow-xl sm:rounded-2xl max-h-[90vh] overflow-y-auto animate-fade-in">
              <div className="flex items-center justify-between">
                {submissionMethod ? (
                  <button
                    type="button"
                    onClick={backToMethodSelection}
                    className="inline-flex items-center gap-2 rounded-md border border-border bg-background px-2 py-1 text-xs font-semibold text-foreground transition hover:bg-muted/60"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Назад
                  </button>
                ) : (
                  <div className="h-7" />
                )}
                <button
                  type="button"
                  onClick={closeSubmission}
                  className="rounded-md border border-border bg-background p-2 text-foreground transition hover:bg-muted/60"
                >
                  <XIcon className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-3">
                <h2 className="text-lg font-semibold">Сдать задачу</h2>
                <p className="text-xs text-muted-foreground">{activeTask.title}</p>
              </div>

              {submissionMethod === null && (
                <div className="mt-4 space-y-3 animate-fade-in">
                  <button
                    type="button"
                    onClick={() => handleSelectAI(activeTask)}
                    className="w-full rounded-xl border border-border bg-card px-4 py-3 text-left transition hover:border-primary"
                  >
                    <div className="flex items-center gap-3">
                      <div className="flex h-10 w-10 items-center justify-center rounded-full bg-secondary/50">
                        <Bot className="h-5 w-5" />
                      </div>
                      <div>
                        <p className="text-sm font-semibold">Пусть AI найдёт</p>
                        <p className="text-xs text-muted-foreground">
                          AI агент сам найдёт файлы и проверит их
                        </p>
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => handleSelectManual(activeTask)}
                    className="w-full rounded-xl border border-border bg-card px-4 py-3 text-left transition hover:border-primary"
                  >
                    <div className="flex items-center gap-3">
                      <div className="flex h-10 w-10 items-center justify-center rounded-full bg-secondary/50">
                        <Search className="h-5 w-5" />
                      </div>
                      <div>
                        <p className="text-sm font-semibold">Найду сам</p>
                        <p className="text-xs text-muted-foreground">
                          Выберу репозиторий, ветку и коммит
                        </p>
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={handleSelectUpload}
                    className="w-full rounded-xl border border-border bg-card px-4 py-3 text-left transition hover:border-primary"
                  >
                    <div className="flex items-center gap-3">
                      <div className="flex h-10 w-10 items-center justify-center rounded-full bg-secondary/50">
                        <Upload className="h-5 w-5" />
                      </div>
                      <div>
                        <p className="text-sm font-semibold">Загрузить файлы</p>
                        <p className="text-xs text-muted-foreground">
                          Отправлю файлы напрямую на проверку
                        </p>
                      </div>
                    </div>
                  </button>
                </div>
              )}

              {submissionMethod === "manual" && (
                <div className="mt-4 space-y-4 animate-fade-in">
                  {(verificationStep === "form" || verificationStep === "idle") && (
                    <div className="space-y-3">
                      <p className="text-xs text-muted-foreground">
                        Чтобы сдать задачу, выберите репозиторий, ветку и коммит —
                        AI проверит выполнение.
                      </p>
                      <div>
                        <label className="text-xs text-muted-foreground">Репозиторий</label>
                        <select
                          value={selectedRepo}
                          onChange={(event) =>
                            handleRepoChange(activeTask.id, event.target.value)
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
                            handleBranchChange(activeTask.id, event.target.value)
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
                          <label className="text-xs text-muted-foreground">Коммит</label>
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
                        onClick={() => startVerification(activeTask)}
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

                  {verificationStep === "running" && (
                    <div className="flex flex-col items-center gap-2 text-sm text-muted-foreground">
                      <Loader2 className="h-5 w-5 animate-spin text-primary" />
                      <span>AI проверяет ваш коммит...</span>
                    </div>
                  )}

                  {verificationStep === "result" && verificationResult && (
                    <div className="space-y-3">
                      <div className="flex items-center gap-2">
                        {verificationResult.passed ? (
                          <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                        ) : (
                          <XCircle className="h-5 w-5 text-red-400" />
                        )}
                        <span className="text-sm font-semibold">
                          {verificationResultType === "cooldown"
                            ? "Лимит AI запросов"
                            : verificationResult.passed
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
                          onClick={closeSubmission}
                          className="flex-1 rounded-md bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground transition hover:bg-primary/90"
                        >
                          Закрыть
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {submissionMethod === "ai" && (
                <div className="mt-4 space-y-4 animate-fade-in">
                  {aiFinding && (
                    <div className="space-y-3 text-sm text-muted-foreground">
                      <div className="flex flex-col items-center gap-2">
                        <Loader2 className="h-6 w-6 animate-spin text-primary" />
                        <span>AI агент ищет файлы...</span>
                      </div>
                      <div className="space-y-2">
                        <div
                          className={`overflow-hidden transition-all duration-500 ease-out ${
                            aiPhase1Complete
                              ? "opacity-0 max-h-0 -translate-y-2 pointer-events-none"
                              : "opacity-100 max-h-64 translate-y-0"
                          }`}
                        >
                          <div className="space-y-2">
                            {aiToolLog.slice(-5).map((entry, idx) => (
                              <div
                                key={`${entry.tool}-${entry.timestamp}-${idx}`}
                                className={`flex items-center gap-2 rounded-md border px-2 py-1 text-xs ${
                                  entry.status === "completed"
                                    ? "border-emerald-500/40 bg-emerald-500/10"
                                    : "border-primary/40 bg-primary/10 animate-pulse"
                                }`}
                              >
                                {entry.status === "completed" ? (
                                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                                ) : (
                                  <Loader2 className="h-4 w-4 animate-spin text-primary" />
                                )}
                                <span className="font-mono">{entry.tool}</span>
                                {entry.args && Object.keys(entry.args).length > 0 && (
                                  <span className="text-[11px] text-muted-foreground truncate">
                                    ({Object.values(entry.args)[0]?.toString().substring(0, 30)})
                                  </span>
                                )}
                              </div>
                            ))}
                            {aiToolLog.length === 0 && (
                              <div className="rounded-md border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                                Инициализация...
                              </div>
                            )}
                          </div>
                        </div>

                        <div
                          className={`overflow-hidden transition-all duration-500 ease-out ${
                            aiPhase1Complete
                              ? "opacity-100 max-h-72 translate-y-0"
                              : "opacity-0 max-h-0 translate-y-2 pointer-events-none"
                          }`}
                        >
                          <div className="rounded-md border border-border bg-muted/30 p-3 text-foreground">
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-semibold">Критерии проверки</span>
                              <span className="text-[11px] text-muted-foreground">
                                {aiCriteria.length > 0 ? `${aiCriteria.length} шт.` : "—"}
                              </span>
                            </div>
                            <div className="mt-2 max-h-40 overflow-y-auto pr-1 space-y-2">
                              {aiCriteria.length > 0 ? (
                                aiCriteria.map((criterion, index) => (
                                  <div
                                    key={`${criterion.id}-${index}`}
                                    className="flex items-start gap-2 rounded-md border border-border/60 bg-background/60 px-2 py-1 text-[11px]"
                                  >
                                    <span className="font-mono text-muted-foreground shrink-0">
                                      {criterion.id}
                                    </span>
                                    <span className="text-foreground">{criterion.text}</span>
                                  </div>
                                ))
                              ) : (
                                <div className="text-[11px] text-muted-foreground">
                                  Критерии формируются...
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        Можете закрыть окно — поиск продолжится в фоне
                      </p>
                    </div>
                  )}

                  {!aiFinding && aiResult && (
                    <div className="space-y-3">
                      <div className="flex items-center gap-2">
                        {aiResult.passed && aiResult.type === "file-finder" ? (
                          <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                        ) : (
                          <XCircle className="h-5 w-5 text-red-400" />
                        )}
                        <span className="text-sm font-semibold">
                          {aiResult.type === "cooldown"
                            ? "Лимит AI запросов"
                            : aiResult.passed
                            ? "Проверка пройдена"
                            : "Проверка не пройдена"}
                        </span>
                      </div>

                      {aiResult.confidence > 0 && (
                        <p className="text-xs text-muted-foreground">
                          Уверенность: {aiResult.confidence}%
                        </p>
                      )}

                      {aiResult.reasoning && (
                        <div className="rounded-md border border-border bg-card p-2 text-xs text-foreground whitespace-pre-wrap">
                          {aiResult.reasoning}
                        </div>
                      )}

                      {aiResult.filesFound.length > 0 && (
                        <div className="rounded-md border border-border bg-muted/30 p-2 text-xs text-foreground">
                          <p className="font-semibold mb-1">Найденные файлы:</p>
                          <ul className="space-y-1">
                            {aiResult.filesFound.map((file, idx) => (
                              <li key={`${idx}-${formatFoundFile(file)}`}>
                                • {formatFoundFile(file)}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      <div className="flex gap-2">
                        <button
                          onClick={closeSubmission}
                          className="flex-1 rounded-md bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground transition hover:bg-primary/90"
                        >
                          Закрыть
                        </button>
                        {!aiResult.passed && aiResult.isRateLimit && (
                          <button
                            onClick={() => handleSelectManual(activeTask)}
                            className="flex-1 rounded-md border border-border bg-background px-3 py-2 text-xs font-semibold text-foreground transition hover:bg-muted/60"
                          >
                            Попробовать вручную
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {!aiFinding && !aiResult && (
                    <button
                      onClick={() => startFileFinder(activeTask)}
                      className="w-full rounded-md bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground transition hover:bg-primary/90"
                    >
                      Запустить поиск
                    </button>
                  )}
                </div>
              )}

              {submissionMethod === "upload" && (
                <div className="mt-4 space-y-4 animate-fade-in">
                  {!isUploading && !uploadResult && (
                    <div className="space-y-3">
                      <p className="text-xs text-muted-foreground">
                        Загрузите до {MAX_UPLOAD_FILES} файлов (до 50MB каждый) —
                        AI проверит выполнение.
                      </p>
                      <input
                        ref={uploadInputRef}
                        type="file"
                        multiple
                        className="hidden"
                        onChange={(event) => handleFileSelect(event.target.files)}
                      />
                      <button
                        type="button"
                        onClick={() => uploadInputRef.current?.click()}
                        className="w-full rounded-md border border-border bg-background px-3 py-2 text-xs font-semibold text-foreground transition hover:bg-muted/60"
                      >
                        Выбрать файлы
                      </button>

                      {uploadedFiles.length > 0 && (
                        <div className="space-y-2">
                          {uploadedFiles.map((file, idx) => (
                            <div
                              key={`${file.name}-${file.size}-${idx}`}
                              className="flex items-center justify-between rounded-md border border-border bg-muted/30 px-3 py-2 text-xs"
                            >
                              <div>
                                <p className="font-semibold text-foreground">{file.name}</p>
                                <p className="text-[11px] text-muted-foreground">
                                  {formatFileSize(file.size)}
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => removeUploadedFile(idx)}
                                className="text-[11px] text-destructive-foreground hover:text-destructive"
                              >
                                Удалить
                              </button>
                            </div>
                          ))}
                        </div>
                      )}

                      {uploadError && (
                        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-foreground">
                          {uploadError}
                        </div>
                      )}

                      <button
                        onClick={() => startFileUpload(activeTask)}
                        className="w-full rounded-md bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground transition hover:bg-primary/90"
                      >
                        Отправить на проверку
                      </button>
                    </div>
                  )}

                  {isUploading && (
                    <div className="flex flex-col items-center gap-2 text-sm text-muted-foreground">
                      <Loader2 className="h-5 w-5 animate-spin text-primary" />
                      <span>AI проверяет файлы...</span>
                    </div>
                  )}

                  {uploadResult && (
                    <div className="space-y-3">
                      <div className="flex items-center gap-2">
                        {uploadResult.passed && uploadResult.type === "file-upload" ? (
                          <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                        ) : (
                          <XCircle className="h-5 w-5 text-red-400" />
                        )}
                        <span className="text-sm font-semibold">
                          {uploadResult.type === "cooldown"
                            ? "Лимит AI запросов"
                            : uploadResult.passed
                            ? "Проверка пройдена"
                            : "Проверка не пройдена"}
                        </span>
                      </div>

                      {uploadResult.confidence > 0 && (
                        <p className="text-xs text-muted-foreground">
                          Уверенность: {uploadResult.confidence}%
                        </p>
                      )}

                      {uploadResult.feedback && (
                        <div className="rounded-md border border-border bg-card p-2 text-xs text-foreground whitespace-pre-wrap">
                          {uploadResult.feedback}
                        </div>
                      )}

                      {uploadResult.commitSha && uploadResult.repo && (
                        <div className="rounded-md border border-border bg-muted/30 p-2 text-xs text-foreground">
                          <p>Файлы загружены в репозиторий: {uploadResult.repo}</p>
                          <p className="mt-1 text-[11px] text-muted-foreground">
                            Commit: {uploadResult.commitSha.slice(0, 7)}
                          </p>
                        </div>
                      )}

                      <button
                        onClick={closeSubmission}
                        className="w-full rounded-md bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground transition hover:bg-primary/90"
                      >
                        Закрыть
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default MobileApp;
