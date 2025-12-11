import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import "https://deno.land/x/xhr@0.1.0/mod.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { repo, commitSha, taskDescription, taskId } = await req.json();

    if (!repo || !commitSha || !taskDescription) {
      return new Response(JSON.stringify({ error: "Repository, commit SHA, and task description are required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const GITLAB_TOKEN = Deno.env.get("GITLAB_TOKEN");
    const GITLAB_URL = Deno.env.get("GITLAB_URL") || "https://git.swifttask.ru";
    const OPENAI_KEY = Deno.env.get("OPENAI_KEY");

    if (!GITLAB_TOKEN || !OPENAI_KEY) {
      console.error("Missing required environment variables");
      return new Response(JSON.stringify({ error: "Server configuration error" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    console.log(`Verifying code for repo: ${repo}, commit: ${commitSha}`);

    const encodedRepo = encodeURIComponent(repo);

    // Load existing verification history if taskId provided
    let verificationHistory = [];
    if (taskId) {
      const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
      const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

      const taskResponse = await fetch(`${SUPABASE_URL}/rest/v1/tasks?id=eq.${taskId}&select=verification_history`, {
        headers: {
          Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
          apikey: SUPABASE_SERVICE_ROLE_KEY,
        },
      });

      if (taskResponse.ok) {
        const taskData = await taskResponse.json();
        if (taskData && taskData[0] && taskData[0].verification_history) {
          verificationHistory = taskData[0].verification_history;
          console.log(`Loaded ${verificationHistory.length} previous verification attempts`);
        }
      }
    }

    // Fetch commit details from GitLab
    const commitResponse = await fetch(
      `${GITLAB_URL}/api/v4/projects/${encodedRepo}/repository/commits/${commitSha}`,
      {
        headers: {
          "PRIVATE-TOKEN": GITLAB_TOKEN,
          "Content-Type": "application/json",
        },
      }
    );

    if (!commitResponse.ok) {
      console.error("GitLab API error:", commitResponse.status);
      return new Response(JSON.stringify({ error: "Failed to fetch commit from GitLab" }), {
        status: commitResponse.status,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const commitData = await commitResponse.json();

    // Fetch commit diff
    const diffResponse = await fetch(
      `${GITLAB_URL}/api/v4/projects/${encodedRepo}/repository/commits/${commitSha}/diff`,
      {
        headers: {
          "PRIVATE-TOKEN": GITLAB_TOKEN,
          "Content-Type": "application/json",
        },
      }
    );

    if (!diffResponse.ok) {
      return new Response(JSON.stringify({ error: "Failed to fetch diff from GitLab" }), {
        status: diffResponse.status,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const diffs = await diffResponse.json();

    // Fetch full content for each changed file
    const fileContents = await Promise.all(
      diffs.map(async (diff: any) => {
        const filename = diff.new_path || diff.old_path;
        try {
          if (diff.deleted_file) {
            return `File: ${filename}\nStatus: deleted\n`;
          }

          const encodedPath = encodeURIComponent(filename);
          const contentResponse = await fetch(
            `${GITLAB_URL}/api/v4/projects/${encodedRepo}/repository/files/${encodedPath}?ref=${commitSha}`,
            {
              headers: {
                "PRIVATE-TOKEN": GITLAB_TOKEN,
                "Content-Type": "application/json",
              },
            }
          );

          if (!contentResponse.ok) {
            return `File: ${filename}\nStatus: ${diff.new_file ? "added" : "modified"}\nError: Could not fetch content\n`;
          }

          const fileData = await contentResponse.json();
          // UTF-8 safe base64 decoding
          let content = '';
          try {
            const binary = atob(fileData.content.replace(/\n/g, ''));
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) {
              bytes[i] = binary.charCodeAt(i);
            }
            content = new TextDecoder('utf-8').decode(bytes);
          } catch (e) {
            console.error(`Base64 decode error for ${filename}:`, e);
            content = '';
          }
          const additions = diff.diff ? diff.diff.split('\n').filter((l: string) => l.startsWith('+')).length : 0;
          const deletions = diff.diff ? diff.diff.split('\n').filter((l: string) => l.startsWith('-')).length : 0;

          return `File: ${filename}\nStatus: ${diff.new_file ? "added" : "modified"}\nChanges: +${additions} -${deletions}\n\nFull file content:\n${content}`;
        } catch (error) {
          return `File: ${filename}\nStatus: ${diff.new_file ? "added" : "modified"}\nError: ${error instanceof Error ? error.message : "Unknown"}\n`;
        }
      })
    );

    const changesDescription = fileContents.join("\n\n---\n\n");

    // Build history context
    let historyContext = "";
    if (verificationHistory.length > 0) {
      historyContext =
        "\n\nPrevious verification attempts:\n" +
        verificationHistory
          .map((attempt: any, index: number) => {
            return `
Attempt ${index + 1} (${new Date(attempt.timestamp).toLocaleString()}):
Commit: ${attempt.commit_sha?.substring(0, 7)} - ${attempt.commit_message}
Result: ${attempt.result?.passed ? "PASSED" : "FAILED"} (Confidence: ${attempt.result?.confidence}%)
Feedback: ${attempt.result?.feedback}
${attempt.result?.issues?.length > 0 ? "Issues: " + attempt.result.issues.join("; ") : ""}
`;
          })
          .join("\n---\n");
    }

    const prompt = `You are a code reviewer. Verify if the code changes match the task requirements.

Task Description:
${taskDescription}
${historyContext}

Current commit being verified:
Commit Message: ${commitData.message}

Changed Files (Full Content):
${changesDescription}

Analyze if the code properly implements the task. Consider:
1. Does the code address the task requirements?
2. Is the implementation correct and complete?
3. Does the commit message relate to the task?
4. IMPORTANT: Consider all previous verification attempts.

Respond with JSON:
{
  "passed": true/false,
  "confidence": 0-100,
  "feedback": "detailed explanation",
  "issues": ["list of issues or empty array"]
}`;

    console.log("Sending verification request to OpenAI...");

    const openaiResponse = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${OPENAI_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-5.1-codex-max",
        max_output_tokens: 80000,
        reasoning: { effort: "high" },
        input: [
          {
            role: "system",
            content: "You are a helpful code reviewer. Always respond with valid JSON. Be concise.",
          },
          { role: "user", content: prompt },
        ],
        text: { format: { type: "json_object" } },
      }),
    });

    if (!openaiResponse.ok) {
      const errorText = await openaiResponse.text();
      console.error("OpenAI API error:", openaiResponse.status, errorText);
      return new Response(JSON.stringify({ error: "AI verification failed" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const openaiData = await openaiResponse.json();

    // Parse response
    let aiResponse;
    try {
      const messageOutput = Array.isArray(openaiData.output)
        ? openaiData.output.find((item: any) => item.type === "message")
        : null;
      const firstContent = messageOutput?.content?.[0];
      const messageContent = firstContent?.text ?? firstContent?.output_text ?? null;

      if (!messageContent) {
        throw new Error("No content in OpenAI response");
      }

      aiResponse = typeof messageContent === "string" ? JSON.parse(messageContent) : messageContent;

      if (typeof aiResponse.passed !== "boolean") throw new Error('Invalid "passed" field');
      if (typeof aiResponse.confidence !== "number") throw new Error('Invalid "confidence" field');
      if (typeof aiResponse.feedback !== "string") throw new Error('Invalid "feedback" field');
      if (!Array.isArray(aiResponse.issues)) aiResponse.issues = [];
    } catch (parseError) {
      console.error("Error parsing OpenAI response:", parseError);
      return new Response(
        JSON.stringify({ error: "Failed to parse AI response", details: parseError instanceof Error ? parseError.message : "Unknown" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Save to database if taskId provided
    if (taskId) {
      const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
      const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

      const newHistoryEntry = {
        timestamp: new Date().toISOString(),
        commit_sha: commitSha,
        commit_message: commitData.message,
        commit_author: commitData.author_name,
        files_changed: diffs.length,
        changes_diff: changesDescription,
        result: aiResponse,
      };

      const updatedHistory = [...verificationHistory, newHistoryEntry];

      await fetch(`${SUPABASE_URL}/rest/v1/tasks?id=eq.${taskId}`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
          apikey: SUPABASE_SERVICE_ROLE_KEY,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ai_verification_context: prompt,
          ai_full_response: openaiData,
          verification_history: updatedHistory,
        }),
      });
    }

    return new Response(
      JSON.stringify({
        passed: aiResponse.passed,
        confidence: aiResponse.confidence,
        feedback: aiResponse.feedback,
        issues: aiResponse.issues || [],
        commitInfo: {
          message: commitData.message,
          author: commitData.author_name,
          date: commitData.authored_date,
          filesChanged: diffs.length,
        },
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (error) {
    console.error("Error in verify-code-with-ai:", error);
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : "Unknown error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
