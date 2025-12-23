import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";
import { getWorkspaceSecrets, determineGitProvider, getWorkspaceContextFromToken } from "../_shared/workspace-utils.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const ACTION_KEY = "code_verification";

interface ModelSettings {
  model_name: string;
  api_provider: string;
  api_endpoint: string;
}

async function getModelSettings(supabaseUrl: string, supabaseKey: string, workspaceId?: string): Promise<ModelSettings | null> {
  try {
    // First try to find workspace-specific settings
    if (workspaceId) {
      const wsResponse = await fetch(
        `${supabaseUrl}/rest/v1/ai_model_settings?action_key=eq.${ACTION_KEY}&workspace_id=eq.${workspaceId}&select=model_name,api_provider,api_endpoint`,
        {
          headers: {
            Authorization: `Bearer ${supabaseKey}`,
            apikey: supabaseKey,
          },
        }
      );
      if (wsResponse.ok) {
        const wsData = await wsResponse.json();
        if (wsData[0]) return wsData[0];
      }
    }

    // Fallback to global settings (workspace_id IS NULL)
    const response = await fetch(
      `${supabaseUrl}/rest/v1/ai_model_settings?action_key=eq.${ACTION_KEY}&workspace_id=is.null&select=model_name,api_provider,api_endpoint`,
      {
        headers: {
          Authorization: `Bearer ${supabaseKey}`,
          apikey: supabaseKey,
        },
      }
    );
    if (!response.ok) return null;
    const data = await response.json();
    return data[0] || null;
  } catch (e) {
    console.error("Failed to fetch model settings:", e);
    return null;
  }
}

async function logTokenUsage(
  supabaseUrl: string,
  supabaseKey: string,
  modelName: string,
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number },
  workspaceId?: string,
) {
  try {
    await fetch(`${supabaseUrl}/rest/v1/token_usage_logs`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${supabaseKey}`,
        apikey: supabaseKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        action_key: ACTION_KEY,
        model_name: modelName,
        prompt_tokens: usage.prompt_tokens,
        completion_tokens: usage.completion_tokens,
        total_tokens: usage.total_tokens,
        workspace_id: workspaceId || null,
      }),
    });
  } catch (e) {
    console.error("Failed to log token usage:", e);
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { repo, commitSha, taskDescription, taskId, workspaceId: requestWorkspaceId } = await req.json();

    if (!repo || !commitSha || !taskDescription) {
      return new Response(JSON.stringify({ error: "Repository, commit SHA, and task description are required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    // Get workspace ID from request or user context
    let workspaceId = requestWorkspaceId;
    let secrets = null;
    
    if (!workspaceId) {
      const authHeader = req.headers.get("authorization");
      if (authHeader) {
        const token = authHeader.replace("Bearer ", "");
        const workspaceContext = await getWorkspaceContextFromToken(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, token);
        if (workspaceContext) {
          workspaceId = workspaceContext.workspaceId;
          secrets = workspaceContext.secrets;
        }
      }
    }

    if (!workspaceId) {
      return new Response(JSON.stringify({ error: "Workspace ID is required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Get workspace secrets if not already loaded from context
    if (!secrets) {
      secrets = await getWorkspaceSecrets(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, workspaceId);
    }
    const gitProvider = determineGitProvider(secrets);

    if (!gitProvider) {
      return new Response(JSON.stringify({ error: "No Git provider configured for this workspace" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Get model settings from database (workspace-specific or global fallback)
    const modelSettings = await getModelSettings(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, workspaceId);
    const apiProvider = modelSettings?.api_provider || "openai";
    const modelName = modelSettings?.model_name || "gpt-5.1-codex-max";

    console.log(`Using provider: ${apiProvider}, model: ${modelName}, git: ${gitProvider.type}`);

    // Get API keys from workspace secrets
    const OPENAI_KEY = secrets.OPENAI_KEY;
    const DEEPSEEK_API_KEY = secrets.DEEPSEEK_API_KEY;

    // Check for required API key
    if (apiProvider === "openai" && !OPENAI_KEY) {
      return new Response(JSON.stringify({ error: "OPENAI_KEY not configured for this workspace" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (apiProvider === "deepseek" && !DEEPSEEK_API_KEY) {
      return new Response(JSON.stringify({ error: "DEEPSEEK_API_KEY not configured for this workspace" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    console.log(`Verifying code for repo: ${repo}, commit: ${commitSha}`);

    // Load existing verification history if taskId provided
    let verificationHistory: any[] = [];
    if (taskId) {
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

    let commitData: any;
    let diffs: any[];
    const encodedRepo = encodeURIComponent(repo);

    if (gitProvider.type === "gitlab") {
      // Fetch commit details from GitLab
      const commitResponse = await fetch(`${gitProvider.baseUrl}/api/v4/projects/${encodedRepo}/repository/commits/${commitSha}`, {
        headers: {
          "PRIVATE-TOKEN": gitProvider.token,
          "Content-Type": "application/json",
        },
      });

      if (!commitResponse.ok) {
        console.error("GitLab API error:", commitResponse.status);
        return new Response(JSON.stringify({ error: "Failed to fetch commit from GitLab" }), {
          status: commitResponse.status,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      commitData = await commitResponse.json();

      // Fetch commit diff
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
        return new Response(JSON.stringify({ error: "Failed to fetch diff from GitLab" }), {
          status: diffResponse.status,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      diffs = await diffResponse.json();
    } else {
      // Fetch from GitHub
      const commitResponse = await fetch(`https://api.github.com/repos/${repo}/commits/${commitSha}`, {
        headers: {
          Authorization: `Bearer ${gitProvider.token}`,
          Accept: "application/vnd.github.v3+json",
        },
      });

      if (!commitResponse.ok) {
        return new Response(JSON.stringify({ error: "Failed to fetch commit from GitHub" }), {
          status: commitResponse.status,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const ghCommit = await commitResponse.json();
      commitData = {
        message: ghCommit.commit.message,
        author_name: ghCommit.commit.author.name,
        authored_date: ghCommit.commit.author.date,
      };

      diffs = (ghCommit.files || []).map((f: any) => ({
        new_path: f.filename,
        old_path: f.filename,
        new_file: f.status === "added",
        deleted_file: f.status === "removed",
        diff: f.patch || "",
      }));
    }

    // Fetch full content for each changed file
    const fileContents = await Promise.all(
      diffs.map(async (diff: any) => {
        const filename = diff.new_path || diff.old_path;
        try {
          if (diff.deleted_file) {
            return `File: ${filename}\nStatus: deleted\n`;
          }

          let content = "";

          if (gitProvider.type === "gitlab") {
            const encodedPath = encodeURIComponent(filename);
            const contentResponse = await fetch(
              `${gitProvider.baseUrl}/api/v4/projects/${encodedRepo}/repository/files/${encodedPath}?ref=${commitSha}`,
              {
                headers: {
                  "PRIVATE-TOKEN": gitProvider.token,
                  "Content-Type": "application/json",
                },
              },
            );

            if (contentResponse.ok) {
              const fileData = await contentResponse.json();
              // UTF-8 safe base64 decoding
              try {
                const binary = atob(fileData.content.replace(/\n/g, ""));
                const bytes = new Uint8Array(binary.length);
                for (let i = 0; i < binary.length; i++) {
                  bytes[i] = binary.charCodeAt(i);
                }
                content = new TextDecoder("utf-8").decode(bytes);
              } catch (e) {
                console.error(`Base64 decode error for ${filename}:`, e);
              }
            }
          } else {
            // GitHub
            const contentResponse = await fetch(
              `https://api.github.com/repos/${repo}/contents/${filename}?ref=${commitSha}`,
              {
                headers: {
                  Authorization: `Bearer ${gitProvider.token}`,
                  Accept: "application/vnd.github.v3+json",
                },
              },
            );

            if (contentResponse.ok) {
              const fileData = await contentResponse.json();
              if (fileData.content) {
                try {
                  const binary = atob(fileData.content.replace(/\n/g, ""));
                  const bytes = new Uint8Array(binary.length);
                  for (let i = 0; i < binary.length; i++) {
                    bytes[i] = binary.charCodeAt(i);
                  }
                  content = new TextDecoder("utf-8").decode(bytes);
                } catch (e) {
                  console.error(`Base64 decode error for ${filename}:`, e);
                }
              }
            }
          }

          const additions = diff.diff ? diff.diff.split("\n").filter((l: string) => l.startsWith("+")).length : 0;
          const deletions = diff.diff ? diff.diff.split("\n").filter((l: string) => l.startsWith("-")).length : 0;

          return `File: ${filename}\nStatus: ${diff.new_file ? "added" : "modified"}\nChanges: +${additions} -${deletions}\n\nFull file content:\n${content}`;
        } catch (error) {
          return `File: ${filename}\nStatus: ${diff.new_file ? "added" : "modified"}\nError: ${error instanceof Error ? error.message : "Unknown"}\n`;
        }
      }),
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
2. Is the implementation complete?
3. IMPORTANT: Consider all previous verification attempts.

Respond with JSON:
{
  "passed": true/false,
  "confidence": 0-100,
  "feedback": "short explanation",
  "issues": ["list of the most important issues or empty array"]
}`;

    const systemPrompt = "You are a helpful code reviewer. Always respond with valid JSON. Be concise.";

    let aiResponse: any;
    let tokenUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    let openaiData: any;

    if (apiProvider === "deepseek") {
      // DeepSeek API (Chat Completions)
      console.log("Sending verification request to DeepSeek...");
      
      const deepseekResponse = await fetch("https://api.deepseek.com/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${DEEPSEEK_API_KEY}`,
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

      if (!deepseekResponse.ok) {
        const errorText = await deepseekResponse.text();
        console.error("DeepSeek API error:", deepseekResponse.status, errorText);
        return new Response(JSON.stringify({ error: "AI verification failed" }), {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      openaiData = await deepseekResponse.json();
      const messageContent = openaiData.choices?.[0]?.message?.content;
      
      if (!messageContent) {
        throw new Error("No content in DeepSeek response");
      }

      aiResponse = JSON.parse(messageContent);
      
      if (openaiData.usage) {
        tokenUsage = {
          prompt_tokens: openaiData.usage.prompt_tokens || 0,
          completion_tokens: openaiData.usage.completion_tokens || 0,
          total_tokens: openaiData.usage.total_tokens || 0,
        };
      }
    } else {
      // OpenAI API
      console.log("Sending verification request to OpenAI...");

      if (modelName === "gpt-5.1-codex-max") {
        // Use Responses API for codex
        const openaiResponse = await fetch("https://api.openai.com/v1/responses", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${OPENAI_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: "gpt-5.1-codex-max",
            max_output_tokens: 10100,
            reasoning: { effort: "low" },
            input: [
              { role: "system", content: systemPrompt },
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

        openaiData = await openaiResponse.json();

        // Parse response from Responses API
        const messageOutput = Array.isArray(openaiData.output)
          ? openaiData.output.find((item: any) => item.type === "message")
          : null;
        const firstContent = messageOutput?.content?.[0];
        const messageContent = firstContent?.text ?? firstContent?.output_text ?? null;

        if (!messageContent) {
          throw new Error("No content in OpenAI response");
        }

        aiResponse = typeof messageContent === "string" ? JSON.parse(messageContent) : messageContent;

        if (openaiData.usage) {
          tokenUsage = {
            prompt_tokens: openaiData.usage.input_tokens || 0,
            completion_tokens: openaiData.usage.output_tokens || 0,
            total_tokens: (openaiData.usage.input_tokens || 0) + (openaiData.usage.output_tokens || 0),
          };
        }
      } else {
        // Use Chat Completions API for gpt-5-mini
        const openaiResponse = await fetch("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${OPENAI_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: modelName,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: prompt },
            ],
            max_completion_tokens: 10000,
            response_format: { type: "json_object" },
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

        openaiData = await openaiResponse.json();
        const messageContent = openaiData.choices?.[0]?.message?.content;

        if (!messageContent) {
          throw new Error("No content in OpenAI response");
        }

        aiResponse = JSON.parse(messageContent);

        if (openaiData.usage) {
          tokenUsage = {
            prompt_tokens: openaiData.usage.prompt_tokens || 0,
            completion_tokens: openaiData.usage.completion_tokens || 0,
            total_tokens: openaiData.usage.total_tokens || 0,
          };
        }
      }
    }

    // Validate response
    if (typeof aiResponse.passed !== "boolean") throw new Error('Invalid "passed" field');
    if (typeof aiResponse.confidence !== "number") throw new Error('Invalid "confidence" field');
    if (typeof aiResponse.feedback !== "string") throw new Error('Invalid "feedback" field');
    if (!Array.isArray(aiResponse.issues)) aiResponse.issues = [];

    // Log token usage
    await logTokenUsage(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, modelName, tokenUsage, workspaceId);

    // Save to database if taskId provided
    if (taskId) {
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
      { headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (error) {
    console.error("Error in verify-code-with-ai:", error);
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : "Unknown error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
