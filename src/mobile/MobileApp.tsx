import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { AlertTriangle, CalendarDays, CheckCircle2, Clock, Play } from "lucide-react";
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
  const [submitLoading, setSubmitLoading] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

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

  const handleSubmitTask = async (taskId: string) => {
    if (!workspaceId) return;
    setSubmitLoading(taskId);
    try {
      const updated = await mobileApi.post<Task>("/tasks/update", {
        workspace_uuid: workspaceId,
        task_id: taskId,
        patch: {
          status: "completed",
          completed_at: new Date().toISOString(),
        },
      });
      setTasks((prev) => prev.map((task) => (task.id === taskId ? updated : task)));
    } catch (error) {
      if (error instanceof SessionExpiredError) {
        handleAuthExpired();
        return;
      }
      setTasksError("Не удалось сдать задачу");
    } finally {
      setSubmitLoading(null);
    }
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

                <div className="mt-4 flex items-center justify-end">
                  <button
                    onClick={() => handleSubmitTask(task.id)}
                    disabled={isCompleted || submitLoading === task.id}
                    className="rounded-md bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground transition hover:bg-primary/90 disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground"
                  >
                    {isCompleted ? "Сдано" : submitLoading === task.id ? "Сдаём..." : "Сдать"}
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
