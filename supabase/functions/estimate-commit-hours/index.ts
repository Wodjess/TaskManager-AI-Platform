import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Primary extensions - no line limit
const PRIMARY_EXTENSIONS = [".sh", ".py", ".cs", ".js", ".jsx"];
// Secondary extensions - 100 line limit
const SECONDARY_EXTENSIONS = [".ts", ".tsx", ".json", ".yaml", ".yml", ".md", ".sql", ".html", ".css", ".scss"];
const ALL_EXTENSIONS = [...PRIMARY_EXTENSIONS, ...SECONDARY_EXTENSIONS];
const MAX_LINES_SECONDARY = 100;

const ORG_NAME = "The-BM-AI";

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
  githubUsername: string;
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
      if (response.status === 403 && response.headers.get("X-RateLimit-Remaining") === "0") {
        const resetTime = parseInt(response.headers.get("X-RateLimit-Reset") || "0") * 1000;
        const waitTime = Math.max(resetTime - Date.now(), 1000);
        console.log(`Rate limited, waiting ${waitTime}ms`);
        await new Promise((resolve) => setTimeout(resolve, Math.min(waitTime, 60000)));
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

async function getOrgRepos(githubToken: string): Promise<string[]> {
  const repos: string[] = [];
  let page = 1;

  while (true) {
    const response = await fetchWithRetry(`https://api.github.com/orgs/${ORG_NAME}/repos?per_page=100&page=${page}`, {
      headers: {
        Authorization: `Bearer ${githubToken}`,
        Accept: "application/vnd.github.v3+json",
      },
    });

    if (!response.ok) {
      console.error(`Failed to fetch repos: ${response.status}`);
      break;
    }

    const data = await response.json();
    if (data.length === 0) break;

    repos.push(...data.map((r: any) => r.name));
    page++;
  }

  return repos;
}

async function getRepoBranches(repo: string, githubToken: string): Promise<string[]> {
  const response = await fetchWithRetry(`https://api.github.com/repos/${ORG_NAME}/${repo}/branches?per_page=100`, {
    headers: {
      Authorization: `Bearer ${githubToken}`,
      Accept: "application/vnd.github.v3+json",
    },
  });

  if (!response.ok) return [];

  const data = await response.json();
  return data.map((b: any) => b.name);
}

async function getCommitsForDate(repo: string, branch: string, date: string, githubToken: string): Promise<any[]> {
  const startDate = new Date(date);
  startDate.setHours(0, 0, 0, 0);

  const endDate = new Date(date);
  endDate.setHours(23, 59, 59, 999);

  const response = await fetchWithRetry(
    `https://api.github.com/repos/${ORG_NAME}/${repo}/commits?sha=${encodeURIComponent(branch)}&since=${startDate.toISOString()}&until=${endDate.toISOString()}&per_page=100`,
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

async function getCommitDetails(repo: string, sha: string, githubToken: string): Promise<any> {
  const response = await fetchWithRetry(`https://api.github.com/repos/${ORG_NAME}/${repo}/commits/${sha}`, {
    headers: {
      Authorization: `Bearer ${githubToken}`,
      Accept: "application/vnd.github.v3+json",
    },
  });

  if (!response.ok) return null;

  return await response.json();
}

async function collectUserCommits(githubUsername: string, date: string, githubToken: string): Promise<CommitData[]> {
  const commits: CommitData[] = [];
  const repos = await getOrgRepos(githubToken);
  const seenShas = new Set<string>();

  console.log(`Collecting commits for ${githubUsername} on ${date} from ${repos.length} repos`);

  for (const repo of repos) {
    const branches = await getRepoBranches(repo, githubToken);

    for (const branch of branches) {
      const branchCommits = await getCommitsForDate(repo, branch, date, githubToken);

      for (const commit of branchCommits) {
        // Filter by author
        const authorLogin = commit.author?.login || commit.commit?.author?.name || "";
        if (authorLogin.toLowerCase() !== githubUsername.toLowerCase()) continue;

        // Skip duplicates
        if (seenShas.has(commit.sha)) continue;
        seenShas.add(commit.sha);

        // Get full commit details
        const details = await getCommitDetails(repo, commit.sha, githubToken);
        if (!details) continue;

        // Filter files by extension
        const relevantFiles = (details.files || []).filter((f: any) => {
          const ext = f.filename.substring(f.filename.lastIndexOf(".")).toLowerCase();
          return ALL_EXTENSIONS.includes(ext);
        });

        if (relevantFiles.length === 0) continue;

        commits.push({
          sha: commit.sha,
          message: commit.commit?.message || "",
          timestamp: commit.commit?.author?.date || "",
          repo,
          branch,
          stats: {
            additions: details.stats?.additions || 0,
            deletions: details.stats?.deletions || 0,
            changedFiles: relevantFiles.length,
          },
          files: relevantFiles.map((f: any) => ({
            filename: f.filename,
            status: f.status,
            additions: f.additions,
            deletions: f.deletions,
            patch: truncatePatch(f.patch, f.filename),
          })),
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
  openaiKey: string,
): Promise<{ hours: number; reasoning: string }> {
  if (userCommits.commits.length === 0) {
    return { hours: 0, reasoning: "Нет коммитов за этот день" };
  }

  const prompt = `Проанализируй коммиты разработчика ${userCommits.fullName} (GitHub: ${userCommits.githubUsername}) за ${userCommits.date}.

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
3. Время между коммитами (С этим надо быть аккуратным. Учитывай время коммита, понимая, что человек может коммитить каждое свое действие, а может наоборот сделать всего один коммит с большим количеством кода)
4. Типичную скорость разработки для такого типа задач

Ответь в формате JSON:
{
  "estimated_hours": <число с точностью до 0.5>,
  "reasoning": "<краткое объяснение оценки на русском>"
}`;

  console.log(`Sending to GPT-5.1-Codex-Max for ${userCommits.githubUsername}`);

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${openaiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "gpt-5.1-codex-max",
      input: [
        {
          role: "system",
          content:
            "Ты эксперт по оценке времени разработки программного обеспечения. Анализируй код и коммиты, чтобы точно оценить затраченное время. Всегда отвечай валидным JSON.",
        },
        { role: "user", content: prompt },
      ],
      reasoning: { effort: "high" },
      max_output_tokens: 22500,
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

  try {
    const parsed = JSON.parse(content);
    return {
      hours: parsed.estimated_hours || 0,
      reasoning: parsed.reasoning || "Не удалось получить объяснение",
    };
  } catch (e) {
    console.error("Failed to parse AI response:", content);
    return { hours: 0, reasoning: "Ошибка парсинга ответа AI" };
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Check authentication - allow either CRON_SECRET (for cron jobs) or valid JWT (for admin UI)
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

    const GITHUB_TOKEN = Deno.env.get("GITHUB_TOKEN");
    const OPENAI_KEY = Deno.env.get("OPENAI_KEY");
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!GITHUB_TOKEN) throw new Error("GITHUB_TOKEN not configured");
    if (!OPENAI_KEY) throw new Error("OPENAI_KEY not configured");
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) throw new Error("Supabase credentials not configured");

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    const { date, userId, force } = await req.json();
    const targetDate = date || new Date().toISOString().split("T")[0];

    console.log(`Starting estimate-commit-hours for date: ${targetDate}, userId: ${userId || "all"}`);

    // Get users with auto_time_enabled
    let query = supabase
      .from("profiles")
      .select("user_id, username, full_name")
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

        // Collect commits using username as GitHub username
        const commits = await collectUserCommits(user.username, targetDate, GITHUB_TOKEN);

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
          githubUsername: user.username, // username is also GitHub username
          date: targetDate,
          commits,
          totalStats,
        };

        // Estimate hours with AI
        const { hours, reasoning } = await estimateHoursWithAI(userCommits, OPENAI_KEY);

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
