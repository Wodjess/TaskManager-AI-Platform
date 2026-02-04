import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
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

const statusLabels: Record<TaskStatus, string> = {
  pending: "Ожидает",
  in_progress: "В работе",
  completed: "Выполнено",
};

const statusStyles: Record<TaskStatus, string> = {
  pending: "bg-amber-500/15 text-amber-200 border-amber-500/20",
  in_progress: "bg-sky-500/15 text-sky-200 border-sky-500/20",
  completed: "bg-emerald-500/15 text-emerald-200 border-emerald-500/20",
};

const formatDate = (value?: string | null) => {
  if (!value) return "Без дедлайна";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Без дедлайна";
  return new Intl.DateTimeFormat("ru-RU", {
    day: "2-digit",
    month: "short",
  }).format(date);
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
          <h1 className="text-base font-semibold text-foreground mb-2">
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
          <p className="text-sm leading-6 text-foreground/90 mb-2 last:mb-0">
            {children}
          </p>
        ),
        ul: ({ children }) => (
          <ul className="list-disc ml-5 text-sm text-foreground/90 mb-2 last:mb-0">
            {children}
          </ul>
        ),
        ol: ({ children }) => (
          <ol className="list-decimal ml-5 text-sm text-foreground/90 mb-2 last:mb-0">
            {children}
          </ol>
        ),
        li: ({ children }) => <li className="mb-1">{children}</li>,
        code: ({ inline, children }) =>
          inline ? (
            <code className="rounded bg-white/10 px-1 py-0.5 text-xs text-foreground/90">
              {children}
            </code>
          ) : (
            <pre className="rounded-lg bg-black/40 p-3 text-xs text-foreground/90 overflow-x-auto">
              <code>{children}</code>
            </pre>
          ),
        a: ({ href, children }) => (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sky-200 underline underline-offset-4"
          >
            {children}
          </a>
        ),
        blockquote: ({ children }) => (
          <blockquote className="border-l-2 border-white/20 pl-3 text-sm text-foreground/80 italic mb-2 last:mb-0">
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
      <div className="min-h-screen bg-[radial-gradient(circle_at_top,_hsl(215_20%_16%),_hsl(220_15%_6%)_55%)] text-foreground">
        <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-5 py-10">
          <div className="rounded-3xl border border-white/10 bg-card/80 p-6 shadow-2xl backdrop-blur">
            <p className="text-xs uppercase tracking-[0.35em] text-muted-foreground">
              SwiftTask
            </p>
            <h1 className="mt-3 text-2xl font-semibold">Вход для исполнителей</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              Легкая мобильная версия для выполнения задач.
            </p>
            <form className="mt-6 space-y-4" onSubmit={handleLogin}>
              <div>
                <label className="text-xs uppercase tracking-[0.2em] text-muted-foreground">
                  Email
                </label>
                <input
                  name="email"
                  type="email"
                  required
                  className="mt-2 w-full rounded-xl border border-white/10 bg-black/30 px-4 py-3 text-sm text-foreground outline-none focus:border-sky-400/60"
                  placeholder="name@company.com"
                />
              </div>
              <div>
                <label className="text-xs uppercase tracking-[0.2em] text-muted-foreground">
                  Пароль
                </label>
                <input
                  name="password"
                  type="password"
                  required
                  className="mt-2 w-full rounded-xl border border-white/10 bg-black/30 px-4 py-3 text-sm text-foreground outline-none focus:border-sky-400/60"
                  placeholder="Введите пароль"
                />
              </div>
              {authError && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">
                  {authError}
                </div>
              )}
              <button
                type="submit"
                className="w-full rounded-xl bg-sky-400/90 px-4 py-3 text-sm font-semibold text-slate-900 transition hover:bg-sky-300 disabled:opacity-60"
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
      <div className="min-h-screen bg-[radial-gradient(circle_at_top,_hsl(215_20%_16%),_hsl(220_15%_6%)_55%)] text-foreground">
        <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-5 py-10">
          <div className="rounded-3xl border border-white/10 bg-card/80 p-6 text-center shadow-2xl backdrop-blur">
            <p className="text-xs uppercase tracking-[0.35em] text-muted-foreground">
              SwiftTask
            </p>
            <h1 className="mt-4 text-xl font-semibold">
              Администраторы должны заходить только через компьютер
            </h1>
            <button
              onClick={handleSignOut}
              className="mt-6 w-full rounded-xl border border-white/15 bg-white/5 px-4 py-3 text-sm font-semibold text-foreground transition hover:bg-white/10"
            >
              Выйти
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[radial-gradient(circle_at_top,_hsl(215_20%_16%),_hsl(220_15%_6%)_55%)] text-foreground">
      <div className="mx-auto flex min-h-screen max-w-md flex-col px-5 pb-10 pt-8">
        <header className="mb-6 flex items-center justify-between">
          <div>
            <p className="text-xs uppercase tracking-[0.35em] text-muted-foreground">
              SwiftTask
            </p>
            <h1 className="mt-2 text-2xl font-semibold">Мои задачи</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Легкая мобильная версия
            </p>
          </div>
          <button
            onClick={handleSignOut}
            className="rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-semibold text-foreground/90 transition hover:bg-white/10"
          >
            Выйти
          </button>
        </header>

        <div className="mb-4 flex items-center justify-between text-xs text-muted-foreground">
          <span>Всего задач: {tasks.length}</span>
          <button
            onClick={loadTasks}
            className="rounded-full border border-white/10 px-3 py-1 text-xs font-semibold text-foreground/90 transition hover:bg-white/10 disabled:opacity-50"
            disabled={tasksLoading}
          >
            {tasksLoading ? "Обновляем..." : "Обновить"}
          </button>
        </div>

        {tasksError && (
          <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">
            {tasksError}
          </div>
        )}

        {tasksLoading && tasks.length === 0 ? (
          <div className="rounded-2xl border border-white/10 bg-card/70 p-6 text-center text-sm text-muted-foreground">
            Загрузка задач...
          </div>
        ) : null}

        {!tasksLoading && tasks.length === 0 ? (
          <div className="rounded-2xl border border-white/10 bg-card/70 p-6 text-center text-sm text-muted-foreground">
            Активных задач пока нет.
          </div>
        ) : null}

        <div className="space-y-4">
          {tasks.map((task, index) => {
            const isCompleted = task.status === "completed";
            return (
              <div
                key={task.id}
                className="rounded-2xl border border-white/10 bg-card/80 p-4 shadow-lg backdrop-blur animate-fade-in"
                style={{ animationDelay: `${index * 40}ms` }}
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-xs uppercase tracking-[0.2em] text-muted-foreground">
                      Приоритет {task.priority}
                    </p>
                    <h2 className="mt-2 text-lg font-semibold">{task.title}</h2>
                  </div>
                  <span
                    className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${statusStyles[task.status]}`}
                  >
                    {statusLabels[task.status]}
                  </span>
                </div>

                <div className="mt-3 rounded-xl border border-white/5 bg-black/20 p-3">
                  <MarkdownContent
                    content={task.description?.trim() || "Описание отсутствует."}
                  />
                </div>

                <div className="mt-4 flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">
                    Дедлайн: {formatDate(task.deadline)}
                  </span>
                  <button
                    onClick={() => handleSubmitTask(task.id)}
                    disabled={isCompleted || submitLoading === task.id}
                    className="rounded-full bg-emerald-400/90 px-4 py-2 text-xs font-semibold text-emerald-950 transition hover:bg-emerald-300 disabled:cursor-not-allowed disabled:bg-white/10 disabled:text-muted-foreground"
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
