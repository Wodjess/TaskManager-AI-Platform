import { requestJsonObject, logTokenUsage, fetchModelSettings } from "../ai/index.ts";
import { fetchFileContent, type GitProvider } from "../git/index.ts";

const ACTION_KEY = "task_verification";

interface ModelSettings {
  model_name: string;
  api_provider: string;
  api_endpoint: string;
}

interface VerificationJob {
  id: string;
  repo: string;
  commit_sha: string;
  task_description: string;
  task_id?: string | null;
}

interface CommitInfo {
  message: string;
  author_name: string;
  authored_date: string;
}

interface VerificationResult {
  passed: boolean;
  confidence: number;
  feedback: string;
  issues?: string[];
}

export async function getVerificationModelSettings(
  supabaseUrl: string,
  supabaseKey: string,
  workspaceId?: string,
): Promise<ModelSettings | null> {
  return fetchModelSettings<ModelSettings>(
    supabaseUrl,
    supabaseKey,
    ACTION_KEY,
    "model_name,api_provider,api_endpoint",
    workspaceId,
  );
}

export async function createVerificationJob({
  supabase,
  repo,
  commitSha,
  taskDescription,
  taskId,
}: {
  supabase: any;
  repo: string;
  commitSha: string;
  taskDescription: string;
  taskId?: string | null;
}): Promise<VerificationJob> {
  const { data: job, error: jobError } = await supabase
    .from("verification_jobs")
    .insert({
      task_id: taskId || null,
      repo,
      commit_sha: commitSha,
      task_description: taskDescription,
      status: "pending",
    })
    .select()
    .single();

  if (jobError) {
    console.error("[start-verification] Error creating job:", jobError);
    throw jobError;
  }

  return job;
}

export function getVerificationCorsHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  };
}

export async function processVerificationJob({
  supabase,
  supabaseUrl,
  supabaseKey,
  job,
  gitProvider,
  workspaceId,
  secrets,
}: {
  supabase: any;
  supabaseUrl: string;
  supabaseKey: string;
  job: VerificationJob;
  gitProvider: GitProvider;
  workspaceId?: string;
  secrets: Record<string, string>;
}): Promise<void> {
  await supabase
    .from("verification_jobs")
    .update({ status: "processing", updated_at: new Date().toISOString() })
    .eq("id", job.id);

  const { commitData, diffs } = await fetchCommitDetails({
    gitProvider,
    repo: job.repo,
    commitSha: job.commit_sha,
  });

  const fileContents = await Promise.all(
    diffs.map(async (diff: any) => {
      const filename = diff.new_path || diff.old_path || diff.filename;
      if (diff.deleted_file) {
        return {
          filename,
          status: "removed",
          content: null,
        };
      }

      let content = "";
      try {
        const fileContent = await fetchFileContent(gitProvider, job.repo, filename, job.commit_sha);
        if (fileContent) content = fileContent;
      } catch (error) {
        console.error(`[background] Error fetching ${filename}:`, error);
      }

      return {
        filename,
        status: diff.new_file ? "added" : "modified",
        additions: diff.diff ? diff.diff.split("\n").filter((l: string) => l.startsWith("+")).length : 0,
        deletions: diff.diff ? diff.diff.split("\n").filter((l: string) => l.startsWith("-")).length : 0,
        content,
      };
    }),
  );

  let verificationHistory: any[] = [];
  if (job.task_id) {
    const { data: taskData } = await supabase
      .from("tasks")
      .select("verification_history")
      .eq("id", job.task_id)
      .maybeSingle();

    if (taskData && taskData.verification_history) {
      verificationHistory = Array.isArray(taskData.verification_history)
        ? taskData.verification_history.slice(-2)
        : [];
    }
  }

  const filesContext = fileContents
    .map(
      (f) => `
### File: ${f.filename} (${f.status})
${f.additions !== undefined ? `+${f.additions} -${f.deletions} changes` : ""}

\`\`\`
${f.content || "Content not available"}
\`\`\`
`,
    )
    .join("\n\n");

  const historyContext =
    verificationHistory.length > 0
      ? `\n\n## Previous Verification History:\n${verificationHistory
          .map(
            (v: any, i: number) => `
### Verification ${i + 1} (${v.timestamp})
- Commit: ${v.commitSha}
- Result: ${v.passed ? "PASSED" : "FAILED"}
- Confidence: ${v.confidence}%
- Feedback: ${v.feedback}
${v.issues && v.issues.length > 0 ? `- Issues:\n${v.issues.map((issue: string) => `  * ${issue}`).join("\n")}` : ""}
`,
          )
          .join("\n")}`
      : "";

  const prompt = `You are a senior code reviewer. Analyze the following code changes and determine if they correctly implement the task requirements.

## Task Description:
${job.task_description}

## Commit Information:
- SHA: ${job.commit_sha}
- Message: ${commitData.message}
- Author: ${commitData.author_name}
- Date: ${commitData.authored_date}

## Changed Files:
${filesContext}
${historyContext}

## Your Task:
Analyze the code and provide a detailed assessment. You MUST respond with a valid JSON object in this exact format:

{
  "passed": boolean,
  "confidence": number (0-100) of complete,
  "feedback": "string with detailed explanation",
  "issues": ["array", "of", "specific", "issues", "found"]
}

Be meticulous but fair in deciding whether the code implements what is required in the task description.`;

  const settings = await getVerificationModelSettings(supabaseUrl, supabaseKey, workspaceId);
  const modelName = settings?.model_name || "gpt-5.1-codex-max";
  const apiProvider = settings?.api_provider || "openai";

  const openaiKey = secrets.OPENAI_KEY;
  const deepseekKey = secrets.DEEPSEEK_API_KEY;

  if (apiProvider === "openai" && !openaiKey) {
    throw new Error("OPENAI_KEY is not configured for this workspace");
  }
  if (apiProvider === "deepseek" && !deepseekKey) {
    throw new Error("DEEPSEEK_API_KEY is not configured for this workspace");
  }

  const { data: verificationResult, usage } = await requestJsonObject<VerificationResult>({
    provider: apiProvider,
    model: modelName,
    prompt,
    openaiKey,
    deepseekKey,
    maxTokens: 8000,
  });

  if (
    typeof verificationResult.passed !== "boolean" ||
    typeof verificationResult.confidence !== "number" ||
    typeof verificationResult.feedback !== "string"
  ) {
    throw new Error("AI response missing required fields");
  }

  if (usage) {
    await logTokenUsage(supabaseUrl, supabaseKey, ACTION_KEY, modelName, usage, workspaceId);
  }

  if (job.task_id) {
    const newVerificationEntry = {
      timestamp: new Date().toISOString(),
      commit_sha: job.commit_sha,
      commit_message: commitData.message,
      commit_author: commitData.author_name,
      files_changed: diffs.length,
      changes_diff: filesContext,
      result: {
        passed: verificationResult.passed,
        confidence: verificationResult.confidence,
        feedback: verificationResult.feedback,
        issues: verificationResult.issues || [],
      },
    };

    const updatedHistory = [...verificationHistory, newVerificationEntry];

    await supabase
      .from("tasks")
      .update({
        code_review_passed: verificationResult.passed,
        commit_sha: job.commit_sha,
        verification_history: updatedHistory,
        ai_verification_context: prompt,
        ai_full_response: { model: modelName, provider: apiProvider },
        ai_reasoning_summary: verificationResult,
        last_ai_verification_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", job.task_id);
  }

  await supabase
    .from("verification_jobs")
    .update({
      status: "completed",
      result: {
        passed: verificationResult.passed,
        confidence: verificationResult.confidence,
        feedback: verificationResult.feedback,
        issues: verificationResult.issues || [],
        commitInfo: {
          sha: job.commit_sha,
          message: commitData.message,
          author: commitData.author_name,
          date: commitData.authored_date,
        },
      },
      completed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", job.id);
}

export async function fetchCommitDetails({
  gitProvider,
  repo,
  commitSha,
}: {
  gitProvider: GitProvider;
  repo: string;
  commitSha: string;
}): Promise<{ commitData: CommitInfo; diffs: any[] }> {
  const encodedRepo = encodeURIComponent(repo);

  if (gitProvider.type === "gitlab") {
    const commitResponse = await fetch(
      `${gitProvider.baseUrl}/api/v4/projects/${encodedRepo}/repository/commits/${commitSha}`,
      {
        headers: {
          "PRIVATE-TOKEN": gitProvider.token,
          "Content-Type": "application/json",
        },
      },
    );

    if (!commitResponse.ok) {
      throw new Error(`Failed to fetch commit: ${commitResponse.statusText}`);
    }

    const commitData = await commitResponse.json();

    const diffResponse = await fetch(
      `${gitProvider.baseUrl}/api/v4/projects/${encodedRepo}/repository/commits/${commitSha}/diff`,
      {
        headers: {
          "PRIVATE-TOKEN": gitProvider.token,
          "Content-Type": "application/json",
        },
      },
    );

    if (!diffResponse.ok) {
      throw new Error(`Failed to fetch diff: ${diffResponse.statusText}`);
    }

    const diffs = await diffResponse.json();
    return {
      commitData: {
        message: commitData.message,
        author_name: commitData.author_name,
        authored_date: commitData.authored_date,
      },
      diffs,
    };
  }

  const commitResponse = await fetch(
    `https://api.github.com/repos/${repo}/commits/${commitSha}`,
    {
      headers: {
        Authorization: `Bearer ${gitProvider.token}`,
        Accept: "application/vnd.github.v3+json",
      },
    },
  );

  if (!commitResponse.ok) {
    throw new Error(`Failed to fetch commit: ${commitResponse.statusText}`);
  }

  const ghCommit = await commitResponse.json();
  const diffs = (ghCommit.files || []).map((f: any) => ({
    new_path: f.filename,
    old_path: f.filename,
    new_file: f.status === "added",
    deleted_file: f.status === "removed",
    diff: f.patch || "",
  }));

  return {
    commitData: {
      message: ghCommit.commit.message,
      author_name: ghCommit.commit.author.name,
      authored_date: ghCommit.commit.author.date,
    },
    diffs,
  };
}
