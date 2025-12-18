import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getWorkspaceSecrets, determineGitProvider, getCorsHeaders } from "../_shared/workspace-utils.ts";

const ACTION_KEY = "commit_hours_estimation";

// Primary extensions - no line limit
const PRIMARY_EXTENSIONS = [".sh", ".py", ".cs", ".js", ".jsx", ".bsl"];
// Secondary extensions - 100 line limit
const SECONDARY_EXTENSIONS = [".ts", ".tsx", ".json", ".yaml", ".yml", ".md", ".sql", ".html", ".css", ".scss"];
const ALL_EXTENSIONS = [...PRIMARY_EXTENSIONS, ...SECONDARY_EXTENSIONS];
const MAX_LINES_SECONDARY = 100;

interface ModelSettings {
  model_name: string;
  api_provider: string;
  api_endpoint: string;
}

interface CommitFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
}

interface CommitData {
  sha: string;
  message: string;
  timestamp: string;
  repo: string;
  branch: string;
  stats: {
    additions: number;
    deletions: number;
    changedFiles: number;
  };
  files: CommitFile[];
}

interface UserCommits {
  userId: string;
  username: string;
  fullName: string;
  gitlabUsername: string;
  date: string;
  commits: CommitData[];
  totalStats: {
    totalAdditions: number;
    totalDeletions: number;
    totalFiles: number;
    totalCommits: number;
    firstCommit: string | null;
    lastCommit: string | null;
  };
}

async function getModelSettings(supabase: any, workspaceId?: string): Promise<ModelSettings | null> {
  try {
    // First try to find workspace-specific settings
    if (workspaceId) {
      const { data: wsData, error: wsError } = await supabase
        .from("ai_model_settings")
        .select("model_name, api_provider, api_endpoint")
        .eq("action_key", ACTION_KEY)
        .eq("workspace_id", workspaceId)
        .maybeSingle();
      if (!wsError && wsData) return wsData;
    }
    
    // Fallback to global settings (workspace_id IS NULL)
    const { data, error } = await supabase
      .from("ai_model_settings")
      .select("model_name, api_provider, api_endpoint")
      .eq("action_key", ACTION_KEY)
      .is("workspace_id", null)
      .maybeSingle();
    if (error || !data) return null;
    return data;
  } catch (e) {
    console.error("Failed to fetch model settings:", e);
    return null;
  }
}

async function logTokenUsage(
  supabase: any,
  modelName: string,
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number },
  workspaceId?: string,
) {
  try {
    await supabase.from("token_usage_logs").insert({
      action_key: ACTION_KEY,
      model_name: modelName,
      prompt_tokens: usage.prompt_tokens,
      completion_tokens: usage.completion_tokens,
      total_tokens: usage.total_tokens,
      workspace_id: workspaceId || null,
    });
  } catch (e) {
    console.error("Failed to log token usage:", e);
  }
}

function truncatePatch(patch: string | undefined, filename: string): string {
  if (!patch) return "";

  const ext = filename.substring(filename.lastIndexOf(".")).toLowerCase();
  const isPrimary = PRIMARY_EXTENSIONS.includes(ext);

  if (isPrimary) {
    const lines = patch.split("\n");
    if (lines.length > 500) {
      return lines.slice(0, 500).join("\n") + "\n... (truncated, too large)";
    }
    return patch;
  }

  const lines = patch.split("\n");
  if (lines.length > MAX_LINES_SECONDARY) {
    return lines.slice(0, MAX_LINES_SECONDARY).join("\n") + `\n... (truncated at ${MAX_LINES_SECONDARY} lines)`;
  }
  return patch;
}

async function fetchWithRetry(url: string, options: RequestInit, retries = 3): Promise<Response> {
  for (let i = 0; i < retries; i++) {
    try {
      const response = await fetch(url, options);
      if (response.status === 429) {
        const waitTime = 5000 * (i + 1);
        console.log(`Rate limited, waiting ${waitTime}ms`);
        await new Promise((resolve) => setTimeout(resolve, waitTime));
        continue;
      }
      return response;
    } catch (error) {
      if (i === retries - 1) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000 * (i + 1)));
    }
  }
  throw new Error("Max retries exceeded");
}

async function getProjectsGitLab(gitlabToken: string, gitlabUrl: string): Promise<any[]> {
  const projects: any[] = [];
  let page = 1;

  while (true) {
    const response = await fetchWithRetry(
      `${gitlabUrl}/api/v4/projects?min_access_level=10&per_page=100&page=${page}`,
      {
        headers: {
          "PRIVATE-TOKEN": gitlabToken,
          "Content-Type": "application/json",
        },
      },
    );

    if (!response.ok) {
      console.error(`Failed to fetch projects: ${response.status}`);
      break;
    }

    const data = await response.json();
    if (data.length === 0) break;

    projects.push(...data);
    page++;
  }

  console.log(`Fetched ${projects.length} projects from GitLab`);
  return projects;
}

async function getProjectsGitHub(githubToken: string): Promise<any[]> {
  const projects: any[] = [];
  let page = 1;

  while (true) {
    const response = await fetchWithRetry(
      `https://api.github.com/user/repos?per_page=100&page=${page}`,
      {
        headers: {
          Authorization: `Bearer ${githubToken}`,
          Accept: "application/vnd.github.v3+json",
        },
      },
    );

    if (!response.ok) {
      console.error(`Failed to fetch repos from GitHub: ${response.status}`);
      break;
    }

    const data = await response.json();
    if (data.length === 0) break;

    projects.push(...data.map((r: any) => ({
      id: r.id,
      name: r.name,
      path_with_namespace: r.full_name,
      default_branch: r.default_branch,
    })));
    page++;
  }

  console.log(`Fetched ${projects.length} repositories from GitHub`);
  return projects;
}

async function getProjectBranchesGitLab(projectId: number, gitlabToken: string, gitlabUrl: string): Promise<string[]> {
  const response = await fetchWithRetry(`${gitlabUrl}/api/v4/projects/${projectId}/repository/branches?per_page=100`, {
    headers: {
      "PRIVATE-TOKEN": gitlabToken,
      "Content-Type": "application/json",
    },
  });

  if (!response.ok) return [];

  const data = await response.json();
  return data.map((b: any) => b.name);
}

async function getProjectBranchesGitHub(repoFullName: string, githubToken: string): Promise<string[]> {
  const response = await fetchWithRetry(`https://api.github.com/repos/${repoFullName}/branches?per_page=100`, {
    headers: {
      Authorization: `Bearer ${githubToken}`,
      Accept: "application/vnd.github.v3+json",
    },
  });

  if (!response.ok) return [];

  const data = await response.json();
  return data.map((b: any) => b.name);
}

async function getCommitsForDateGitLab(
  projectId: number,
  branch: string,
  date: string,
  gitlabToken: string,
  gitlabUrl: string,
): Promise<any[]> {
  const startDate = new Date(date);
  startDate.setHours(0, 0, 0, 0);

  const endDate = new Date(date);
  endDate.setHours(23, 59, 59, 999);

  const response = await fetchWithRetry(
    `${gitlabUrl}/api/v4/projects/${projectId}/repository/commits?ref_name=${encodeURIComponent(branch)}&since=${startDate.toISOString()}&until=${endDate.toISOString()}&per_page=100`,
    {
      headers: {
        "PRIVATE-TOKEN": gitlabToken,
        "Content-Type": "application/json",
      },
    },
  );

  if (!response.ok) return [];

  return await response.json();
}

async function getCommitsForDateGitHub(
  repoFullName: string,
  branch: string,
  date: string,
  githubToken: string,
): Promise<any[]> {
  const startDate = new Date(date);
  startDate.setHours(0, 0, 0, 0);

  const endDate = new Date(date);
  endDate.setHours(23, 59, 59, 999);

  const response = await fetchWithRetry(
    `https://api.github.com/repos/${repoFullName}/commits?sha=${encodeURIComponent(branch)}&since=${startDate.toISOString()}&until=${endDate.toISOString()}&per_page=100`,
    {
      headers: {
        Authorization: `Bearer ${githubToken}`,
        Accept: "application/vnd.github.v3+json",
      },
    },
  );

  if (!response.ok) return [];

  return await response.json();
}

async function getCommitDiffGitLab(projectId: number, sha: string, gitlabToken: string, gitlabUrl: string): Promise<any[]> {
  const response = await fetchWithRetry(`${gitlabUrl}/api/v4/projects/${projectId}/repository/commits/${sha}/diff`, {
    headers: {
      "PRIVATE-TOKEN": gitlabToken,
      "Content-Type": "application/json",
    },
  });

  if (!response.ok) return [];

  return await response.json();
}

async function getCommitDiffGitHub(repoFullName: string, sha: string, githubToken: string): Promise<any[]> {
  const response = await fetchWithRetry(`https://api.github.com/repos/${repoFullName}/commits/${sha}`, {
    headers: {
      Authorization: `Bearer ${githubToken}`,
      Accept: "application/vnd.github.v3+json",
    },
  });

  if (!response.ok) return [];

  const data = await response.json();
  return (data.files || []).map((f: any) => ({
    new_path: f.filename,
    old_path: f.filename,
    new_file: f.status === "added",
    deleted_file: f.status === "removed",
    diff: f.patch || "",
  }));
}

async function collectUserCommits(
  gitUsername: string,
  date: string,
  gitProvider: { type: string; token: string; url?: string },
): Promise<CommitData[]> {
  const commits: CommitData[] = [];
  const seenShas = new Set<string>();
  const normalizedTarget = gitUsername.toLowerCase().trim();

  if (gitProvider.type === "gitlab") {
    const projects = await getProjectsGitLab(gitProvider.token, gitProvider.baseUrl);

    console.log(`Collecting commits for GitLab user "${gitUsername}" on ${date} from ${projects.length} projects`);

    for (const project of projects) {
      const branches = await getProjectBranchesGitLab(project.id, gitProvider.token, gitProvider.baseUrl);

      for (const branch of branches) {
        const branchCommits = await getCommitsForDateGitLab(project.id, branch, date, gitProvider.token, gitProvider.baseUrl);

        for (const commit of branchCommits) {
          const authorName = (commit.author_name || "").toLowerCase().trim();
          const authorEmail = (commit.author_email || "").toLowerCase().trim();
          const emailPrefix = authorEmail.split("@")[0];
          
          const isMatch =
            authorName === normalizedTarget ||
            emailPrefix === normalizedTarget ||
            authorName.includes(normalizedTarget) ||
            normalizedTarget.includes(authorName);

          if (!isMatch) continue;
          if (seenShas.has(commit.id)) continue;
          seenShas.add(commit.id);

          console.log(`Found commit by ${commit.author_name} in ${project.name}/${branch}`);

          const diffs = await getCommitDiffGitLab(project.id, commit.id, gitProvider.token, gitProvider.baseUrl);

          const relevantFiles = diffs.filter((d: any) => {
            const filename = d.new_path || d.old_path;
            const ext = filename.substring(filename.lastIndexOf(".")).toLowerCase();
            return ALL_EXTENSIONS.includes(ext);
          });

          if (relevantFiles.length === 0) continue;

          const stats = { additions: 0, deletions: 0, changedFiles: relevantFiles.length };
          const files: CommitFile[] = relevantFiles.map((d: any) => {
            const diffLines = (d.diff || "").split("\n");
            const additions = diffLines.filter((l: string) => l.startsWith("+") && !l.startsWith("+++")).length;
            const deletions = diffLines.filter((l: string) => l.startsWith("-") && !l.startsWith("---")).length;
            stats.additions += additions;
            stats.deletions += deletions;

            return {
              filename: d.new_path || d.old_path,
              status: d.new_file ? "added" : d.deleted_file ? "removed" : "modified",
              additions,
              deletions,
              patch: truncatePatch(d.diff, d.new_path || d.old_path),
            };
          });

          commits.push({
            sha: commit.id,
            message: commit.message || "",
            timestamp: commit.authored_date || "",
            repo: project.name,
            branch,
            stats,
            files,
          });
        }
      }
    }
  } else {
    // GitHub
    const projects = await getProjectsGitHub(gitProvider.token);

    console.log(`Collecting commits for GitHub user "${gitUsername}" on ${date} from ${projects.length} repositories`);

    for (const project of projects) {
      const branches = await getProjectBranchesGitHub(project.path_with_namespace, gitProvider.token);

      for (const branch of branches) {
        const branchCommits = await getCommitsForDateGitHub(project.path_with_namespace, branch, date, gitProvider.token);

        for (const commit of branchCommits) {
          const authorName = (commit.commit?.author?.name || "").toLowerCase().trim();
          const authorLogin = (commit.author?.login || "").toLowerCase().trim();
          
          const isMatch =
            authorName === normalizedTarget ||
            authorLogin === normalizedTarget ||
            authorName.includes(normalizedTarget) ||
            normalizedTarget.includes(authorName);

          if (!isMatch) continue;
          if (seenShas.has(commit.sha)) continue;
          seenShas.add(commit.sha);

          console.log(`Found commit by ${commit.commit?.author?.name} in ${project.name}/${branch}`);

          const diffs = await getCommitDiffGitHub(project.path_with_namespace, commit.sha, gitProvider.token);

          const relevantFiles = diffs.filter((d: any) => {
            const filename = d.new_path || d.old_path;
            const ext = filename.substring(filename.lastIndexOf(".")).toLowerCase();
            return ALL_EXTENSIONS.includes(ext);
          });

          if (relevantFiles.length === 0) continue;

          const stats = { additions: 0, deletions: 0, changedFiles: relevantFiles.length };
          const files: CommitFile[] = relevantFiles.map((d: any) => {
            const diffLines = (d.diff || "").split("\n");
            const additions = diffLines.filter((l: string) => l.startsWith("+") && !l.startsWith("+++")).length;
            const deletions = diffLines.filter((l: string) => l.startsWith("-") && !l.startsWith("---")).length;
            stats.additions += additions;
            stats.deletions += deletions;

            return {
              filename: d.new_path || d.old_path,
              status: d.new_file ? "added" : d.deleted_file ? "removed" : "modified",
              additions,
              deletions,
              patch: truncatePatch(d.diff, d.new_path || d.old_path),
            };
          });

          commits.push({
            sha: commit.sha,
            message: commit.commit?.message || "",
            timestamp: commit.commit?.author?.date || "",
            repo: project.name,
            branch,
            stats,
            files,
          });
        }
      }
    }
  }

  commits.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
  return commits;
}

async function estimateHoursWithAI(
  userCommits: UserCommits,
  apiProvider: string,
  modelName: string,
  openaiKey: string,
  deepseekKey: string,
  supabase: any,
  workspaceId?: string,
): Promise<{ hours: number; reasoning: string }> {
  if (userCommits.commits.length === 0) {
    return { hours: 0, reasoning: "Нет коммитов за этот день" };
  }

  const prompt = `Проанализируй коммиты разработчика ${userCommits.fullName} (Git: ${userCommits.gitlabUsername}) за ${userCommits.date}.

СТАТИСТИКА ДНЯ:
- Всего коммитов: ${userCommits.totalStats.totalCommits}
- Добавлено строк: ${userCommits.totalStats.totalAdditions}
- Удалено строк: ${userCommits.totalStats.totalDeletions}
- Изменено файлов: ${userCommits.totalStats.totalFiles}
- Первый коммит: ${userCommits.totalStats.firstCommit || "N/A"}
- Последний коммит: ${userCommits.totalStats.lastCommit || "N/A"}

КОММИТЫ:
${userCommits.commits
  .map(
    (c, i) => `
--- КОММИТ ${i + 1} ---
SHA: ${c.sha.substring(0, 8)}
Время: ${c.timestamp}
Репозиторий: ${c.repo} (ветка: ${c.branch})
Сообщение: ${c.message}
Статистика: +${c.stats.additions} -${c.stats.deletions} (${c.stats.changedFiles} файлов)

Файлы:
${c.files
  .map(
    (f) => `
  ${f.filename} (${f.status}): +${f.additions} -${f.deletions}
  ${f.patch ? `\`\`\`\n${f.patch}\n\`\`\`` : "(без diff)"}
`,
  )
  .join("\n")}
`,
  )
  .join("\n")}

ЗАДАЧА:
Оцени, сколько ЧАСОВ разработчик потратил на написание этого кода. Учитывай:
1. Сложность изменений (простой рефакторинг vs новая функциональность)
2. Количество и качество кода
3. Время между коммитами
4. Типичную скорость разработки для такого типа задач

Ответь в формате JSON:
{
  "estimated_hours": <число с точностью до 0.5>,
  "reasoning": "<краткое объяснение оценки на русском>"
}`;

  const systemPrompt =
    "Ты эксперт по оценке времени разработки программного обеспечения. Анализируй код и коммиты, чтобы точно оценить затраченное время. Всегда отвечай валидным JSON.";

  console.log(`Sending to ${apiProvider}/${modelName} for ${userCommits.gitlabUsername}`);

  let hours = 0;
  let reasoning = "Не удалось получить объяснение";
  let tokenUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };

  try {
    if (apiProvider === "deepseek") {
      const response = await fetch("https://api.deepseek.com/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${deepseekKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: modelName,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: prompt },
          ],
          temperature: 0,
          response_format: { type: "json_object" },
        }),
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error(`DeepSeek API error: ${response.status} - ${errorText}`);
        throw new Error(`DeepSeek API error: ${response.status}`);
      }

      const data = await response.json();
      const content = data.choices?.[0]?.message?.content || "{}";

      const parsed = JSON.parse(content);
      hours = parsed.estimated_hours || 0;
      reasoning = parsed.reasoning || "Не удалось получить объяснение";

      if (data.usage) {
        tokenUsage = {
          prompt_tokens: data.usage.prompt_tokens || 0,
          completion_tokens: data.usage.completion_tokens || 0,
          total_tokens: data.usage.total_tokens || 0,
        };
      }
    } else {
      if (modelName === "gpt-5.1-codex-max") {
        const response = await fetch("https://api.openai.com/v1/responses", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${openaiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: "gpt-5.1-codex-max",
            input: [
              { role: "system", content: systemPrompt },
              { role: "user", content: prompt },
            ],
            reasoning: { effort: "medium" },
            max_output_tokens: 10500,
            text: { format: { type: "json_object" } },
          }),
        });

        if (!response.ok) {
          const errorText = await response.text();
          console.error(`OpenAI API error: ${response.status} - ${errorText}`);
          throw new Error(`OpenAI API error: ${response.status}`);
        }

        const data = await response.json();
        const messageOutput = data.output?.find((o: any) => o.type === "message");
        const content = messageOutput?.content?.[0]?.text || "{}";

        const parsed = JSON.parse(content);
        hours = parsed.estimated_hours || 0;
        reasoning = parsed.reasoning || "Не удалось получить объяснение";

        if (data.usage) {
          tokenUsage = {
            prompt_tokens: data.usage.input_tokens || 0,
            completion_tokens: data.usage.output_tokens || 0,
            total_tokens: (data.usage.input_tokens || 0) + (data.usage.output_tokens || 0),
          };
        }
      } else {
        const response = await fetch("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${openaiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: modelName,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: prompt },
            ],
            max_completion_tokens: 22500,
            response_format: { type: "json_object" },
          }),
        });

        if (!response.ok) {
          const errorText = await response.text();
          console.error(`OpenAI API error: ${response.status} - ${errorText}`);
          throw new Error(`OpenAI API error: ${response.status}`);
        }

        const data = await response.json();
        const content = data.choices?.[0]?.message?.content || "{}";
        const parsed = JSON.parse(content);
        hours = parsed.estimated_hours || 0;
        reasoning = parsed.reasoning || "Не удалось получить объяснение";

        if (data.usage) {
          tokenUsage = {
            prompt_tokens: data.usage.prompt_tokens || 0,
            completion_tokens: data.usage.completion_tokens || 0,
            total_tokens: data.usage.total_tokens || 0,
          };
        }
      }
    }

    await logTokenUsage(supabase, modelName, tokenUsage, workspaceId);
    return { hours, reasoning };
  } catch (e) {
    console.error("Failed to parse AI response:", e);
    return { hours: 0, reasoning: "Ошибка парсинга ответа AI" };
  }
}

serve(async (req) => {
  const corsHeaders = getCorsHeaders(req);
  
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Check authentication
    const cronSecret = req.headers.get("x-cron-secret");
    const expectedSecret = Deno.env.get("CRON_SECRET");
    const authHeader = req.headers.get("authorization");

    const isCronAuth = expectedSecret && cronSecret === expectedSecret;
    const isJwtAuth = authHeader?.startsWith("Bearer ");

    if (!isCronAuth && !isJwtAuth) {
      console.error("Unauthorized: No valid authentication provided");
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) throw new Error("Supabase credentials not configured");

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    const { date, userId, force, workspaceId } = await req.json();
    const targetDate = date || new Date().toISOString().split("T")[0];

    if (!workspaceId) {
      throw new Error("workspaceId is required");
    }

    // Get workspace secrets
    const secrets = await getWorkspaceSecrets(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, workspaceId);
    const gitProvider = determineGitProvider(secrets);

    if (!gitProvider) {
      throw new Error("No Git provider configured for this workspace");
    }

    // Get model settings (workspace-specific or global fallback)
    const modelSettings = await getModelSettings(supabase, workspaceId);
    const apiProvider = modelSettings?.api_provider || "openai";
    const modelName = modelSettings?.model_name || "gpt-5.1-codex-max";

    console.log(`Using provider: ${apiProvider}, model: ${modelName}, git: ${gitProvider.type}`);

    // Get API keys from workspace secrets
    const OPENAI_KEY = secrets.OPENAI_KEY || "";
    const DEEPSEEK_API_KEY = secrets.DEEPSEEK_API_KEY || "";

    // Check for required API key
    if (apiProvider === "openai" && !OPENAI_KEY) throw new Error("OPENAI_KEY not configured for this workspace");
    if (apiProvider === "deepseek" && !DEEPSEEK_API_KEY) throw new Error("DEEPSEEK_API_KEY not configured for this workspace");

    console.log(`Starting estimate-commit-hours for date: ${targetDate}, workspaceId: ${workspaceId}, userId: ${userId || "all"}`);

    // First get workspace members to filter users by workspace
    const { data: workspaceMembers, error: membersError } = await supabase
      .from("workspace_members")
      .select("user_id")
      .eq("workspace_id", workspaceId);

    if (membersError) throw membersError;

    const memberUserIds = workspaceMembers?.map(m => m.user_id) || [];

    if (memberUserIds.length === 0) {
      console.log("No users found in workspace");
      return new Response(JSON.stringify({ success: true, message: "Нет пользователей в workspace" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    console.log(`Found ${memberUserIds.length} members in workspace`);

    // Get profiles only for workspace members with auto_time_enabled
    let query = supabase
      .from("profiles")
      .select("user_id, username, full_name, gitlab_username")
      .eq("auto_time_enabled", true)
      .not("username", "is", null)
      .in("user_id", memberUserIds);

    if (userId) {
      query = query.eq("user_id", userId);
    }

    const { data: users, error: usersError } = await query;

    if (usersError) throw usersError;
    if (!users || users.length === 0) {
      return new Response(JSON.stringify({ success: true, message: "Нет пользователей с включенным Авто Время" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    console.log(`Found ${users.length} users with auto_time_enabled`);

    const results: any[] = [];

    for (const user of users) {
      try {
        console.log(`Processing user: ${user.username}`);

        const formattedDate = new Date(targetDate).toLocaleDateString("ru-RU", {
          day: "2-digit",
          month: "2-digit",
        });
        const taskTitle = `Автоматический подсчет времени за дату: ${formattedDate}`;

        const { data: existingTask } = await supabase
          .from("tasks")
          .select("id")
          .eq("assigned_to", user.user_id)
          .eq("title", taskTitle)
          .eq("workspace_id", workspaceId)
          .single();

        if (existingTask && !force) {
          console.log(`Task already exists for ${user.username}, skipping`);
          results.push({
            userId: user.user_id,
            username: user.username,
            status: "skipped",
            reason: "Задача уже существует",
          });
          continue;
        }

        let gitUsername = user.gitlab_username || user.username;
        if (gitUsername && gitUsername.startsWith("@")) {
          gitUsername = gitUsername.slice(1);
        }

        const commits = await collectUserCommits(gitUsername, targetDate, gitProvider);

        if (commits.length === 0) {
          console.log(`No commits found for ${user.username}`);
          results.push({
            userId: user.user_id,
            username: user.username,
            status: "skipped",
            reason: "Нет коммитов за этот день",
          });
          continue;
        }

        const totalStats = {
          totalAdditions: commits.reduce((sum, c) => sum + c.stats.additions, 0),
          totalDeletions: commits.reduce((sum, c) => sum + c.stats.deletions, 0),
          totalFiles: commits.reduce((sum, c) => sum + c.stats.changedFiles, 0),
          totalCommits: commits.length,
          firstCommit: commits[0]?.timestamp || null,
          lastCommit: commits[commits.length - 1]?.timestamp || null,
        };

        const userCommits: UserCommits = {
          userId: user.user_id,
          username: user.username,
          fullName: user.full_name || user.username,
          gitlabUsername: gitUsername,
          date: targetDate,
          commits,
          totalStats,
        };

        const { hours, reasoning } = await estimateHoursWithAI(
          userCommits,
          apiProvider,
          modelName,
          OPENAI_KEY,
          DEEPSEEK_API_KEY,
          supabase,
          workspaceId,
        );

        console.log(`Estimated ${hours} hours for ${user.username}: ${reasoning}`);

        // Get workspace admin for assigned_by
        const { data: adminMember } = await supabase
          .from("workspace_members")
          .select("user_id")
          .eq("workspace_id", workspaceId)
          .in("role", ["workspace_admin", "admin"])
          .limit(1)
          .single();

        const assignedBy = adminMember?.user_id || user.user_id;

        if (existingTask && force) {
          await supabase
            .from("tasks")
            .update({
              estimated_hours: hours,
              description: reasoning,
              updated_at: new Date().toISOString(),
            })
            .eq("id", existingTask.id);
        } else {
          await supabase.from("tasks").insert({
            title: taskTitle,
            description: reasoning,
            status: "completed",
            assigned_to: user.user_id,
            assigned_by: assignedBy,
            estimated_hours: hours,
            completed_at: new Date().toISOString(),
            workspace_id: workspaceId,
          });
        }

        results.push({
          userId: user.user_id,
          username: user.username,
          status: "success",
          hours,
          reasoning,
          commitsCount: commits.length,
        });
      } catch (userError) {
        console.error(`Error processing user ${user.username}:`, userError);
        results.push({
          userId: user.user_id,
          username: user.username,
          status: "error",
          error: userError instanceof Error ? userError.message : "Unknown error",
        });
      }
    }

    return new Response(JSON.stringify({ success: true, date: targetDate, results }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("Error in estimate-commit-hours:", error);
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : "Unknown error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
