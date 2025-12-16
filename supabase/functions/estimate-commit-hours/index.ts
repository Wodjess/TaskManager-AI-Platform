import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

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

async function getModelSettings(supabase: any): Promise<ModelSettings | null> {
  try {
    const { data, error } = await supabase
      .from("ai_model_settings")
      .select("model_name, api_provider, api_endpoint")
      .eq("action_key", ACTION_KEY)
      .single();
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
) {
  try {
    await supabase.from("token_usage_logs").insert({
      action_key: ACTION_KEY,
      model_name: modelName,
      prompt_tokens: usage.prompt_tokens,
      completion_tokens: usage.completion_tokens,
      total_tokens: usage.total_tokens,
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
    // No limit for primary extensions, but cap at reasonable size
    const lines = patch.split("\n");
    if (lines.length > 500) {
      return lines.slice(0, 500).join("\n") + "\n... (truncated, too large)";
    }
    return patch;
  }

  // Secondary extensions - 100 line limit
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

async function getProjects(gitlabToken: string, gitlabUrl: string): Promise<any[]> {
  const projects: any[] = [];
  let page = 1;

  while (true) {
    // min_access_level=10 = Guest level, gets all accessible projects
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

async function getProjectBranches(projectId: number, gitlabToken: string, gitlabUrl: string): Promise<string[]> {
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

async function getCommitsForDate(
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

async function getCommitDiff(projectId: number, sha: string, gitlabToken: string, gitlabUrl: string): Promise<any[]> {
  const response = await fetchWithRetry(`${gitlabUrl}/api/v4/projects/${projectId}/repository/commits/${sha}/diff`, {
    headers: {
      "PRIVATE-TOKEN": gitlabToken,
      "Content-Type": "application/json",
    },
  });

  if (!response.ok) return [];

  return await response.json();
}

async function collectUserCommits(
  gitlabUsername: string,
  date: string,
  gitlabToken: string,
  gitlabUrl: string,
): Promise<CommitData[]> {
  const commits: CommitData[] = [];
  const projects = await getProjects(gitlabToken, gitlabUrl);
  const seenShas = new Set<string>();

  console.log(`Collecting commits for GitLab user "${gitlabUsername}" on ${date} from ${projects.length} projects`);

  // Normalize for comparison
  const normalizedTarget = gitlabUsername.toLowerCase().trim();

  for (const project of projects) {
    const branches = await getProjectBranches(project.id, gitlabToken, gitlabUrl);

    for (const branch of branches) {
      const branchCommits = await getCommitsForDate(project.id, branch, date, gitlabToken, gitlabUrl);

      for (const commit of branchCommits) {
        // Filter by author with flexible matching
        const authorName = (commit.author_name || "").toLowerCase().trim();
        const authorEmail = (commit.author_email || "").toLowerCase().trim();

        // Match by author_name or email prefix (before @)
        const emailPrefix = authorEmail.split("@")[0];
        const isMatch =
          authorName === normalizedTarget ||
          emailPrefix === normalizedTarget ||
          authorName.includes(normalizedTarget) ||
          normalizedTarget.includes(authorName);

        if (!isMatch) continue;

        // Skip duplicates
        if (seenShas.has(commit.id)) continue;
        seenShas.add(commit.id);

        console.log(`Found commit by ${commit.author_name} (${commit.author_email}) in ${project.name}/${branch}`);

        // Get commit diff
        const diffs = await getCommitDiff(project.id, commit.id, gitlabToken, gitlabUrl);

        // Filter files by extension
        const relevantFiles = diffs.filter((d: any) => {
          const filename = d.new_path || d.old_path;
          const ext = filename.substring(filename.lastIndexOf(".")).toLowerCase();
          return ALL_EXTENSIONS.includes(ext);
        });

        if (relevantFiles.length === 0) continue;

        const stats = {
          additions: 0,
          deletions: 0,
          changedFiles: relevantFiles.length,
        };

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

  // Sort by timestamp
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
): Promise<{ hours: number; reasoning: string }> {
  if (userCommits.commits.length === 0) {
    return { hours: 0, reasoning: "Нет коммитов за этот день" };
  }

  const prompt = `Проанализируй коммиты разработчика ${userCommits.fullName} (GitLab: ${userCommits.gitlabUsername}) за ${userCommits.date}.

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
      // DeepSeek API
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
      // OpenAI API
      if (modelName === "gpt-5.1-codex-max") {
        // Use Responses API for codex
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
            reasoning: { effort: "meddium" },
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
        console.log("OpenAI response:", JSON.stringify(data));

        // Extract message from output array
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
        // Use Chat Completions API for gpt-5-mini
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
        console.log("OpenAI response:", JSON.stringify(data));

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

    // Log token usage
    await logTokenUsage(supabase, modelName, tokenUsage);

    return { hours, reasoning };
  } catch (e) {
    console.error("Failed to parse AI response:", e);
    return { hours: 0, reasoning: "Ошибка парсинга ответа AI" };
  }
}

serve(async (req) => {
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

    const GITLAB_TOKEN = Deno.env.get("GITLAB_TOKEN");
    const GITLAB_URL = Deno.env.get("GITLAB_URL") || "https://git.swifttask.ru";
    const OPENAI_KEY = Deno.env.get("OPENAI_KEY");
    const DEEPSEEK_API_KEY = Deno.env.get("DEEPSEEK_API_KEY");
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!GITLAB_TOKEN) throw new Error("GITLAB_TOKEN not configured");
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) throw new Error("Supabase credentials not configured");

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    // Get model settings
    const modelSettings = await getModelSettings(supabase);
    const apiProvider = modelSettings?.api_provider || "openai";
    const modelName = modelSettings?.model_name || "gpt-5.1-codex-max";

    console.log(`Using provider: ${apiProvider}, model: ${modelName}`);

    // Check for required API key
    if (apiProvider === "openai" && !OPENAI_KEY) throw new Error("OPENAI_KEY not configured");
    if (apiProvider === "deepseek" && !DEEPSEEK_API_KEY) throw new Error("DEEPSEEK_API_KEY not configured");

    const { date, userId, force } = await req.json();
    const targetDate = date || new Date().toISOString().split("T")[0];

    console.log(`Starting estimate-commit-hours for date: ${targetDate}, userId: ${userId || "all"}`);

    // Get users with auto_time_enabled
    let query = supabase
      .from("profiles")
      .select("user_id, username, full_name, gitlab_username")
      .eq("auto_time_enabled", true)
      .not("username", "is", null);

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

        // Check if task already exists for this date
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

        // Use gitlab_username if available, otherwise use username
        // Remove @ prefix if present for API calls
        let gitlabUsername = user.gitlab_username || user.username;
        if (gitlabUsername && gitlabUsername.startsWith("@")) {
          gitlabUsername = gitlabUsername.slice(1);
        }

        // Collect commits
        const commits = await collectUserCommits(gitlabUsername, targetDate, GITLAB_TOKEN, GITLAB_URL);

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

        // Calculate total stats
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
          gitlabUsername,
          date: targetDate,
          commits,
          totalStats,
        };

        // Estimate hours with AI
        const { hours, reasoning } = await estimateHoursWithAI(
          userCommits,
          apiProvider,
          modelName,
          OPENAI_KEY || "",
          DEEPSEEK_API_KEY || "",
          supabase,
        );

        console.log(`Estimated ${hours} hours for ${user.username}: ${reasoning}`);

        // Get admin user for assigned_by (first admin)
        const { data: adminRole } = await supabase
          .from("user_roles")
          .select("user_id")
          .eq("role", "admin")
          .limit(1)
          .single();

        const assignedBy = adminRole?.user_id || user.user_id;

        // Create or update task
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
