import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";
import { getWorkspaceSecrets, determineGitProvider, getWorkspaceContextFromToken } from "../_shared/workspace-utils.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const ACTION_KEY = "task_verification";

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
            apikey: supabaseKey,
            Authorization: `Bearer ${supabaseKey}`,
          },
        },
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
          apikey: supabaseKey,
          Authorization: `Bearer ${supabaseKey}`,
        },
      },
    );

    if (!response.ok) return null;
    const data = await response.json();
    return data[0] || null;
  } catch (error) {
    console.error("Error fetching model settings:", error);
    return null;
  }
}

async function logTokenUsage(
  supabaseUrl: string,
  supabaseKey: string,
  modelName: string,
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number },
  workspaceId?: string,
): Promise<void> {
  try {
    await fetch(`${supabaseUrl}/rest/v1/token_usage_logs`, {
      method: "POST",
      headers: {
        apikey: supabaseKey,
        Authorization: `Bearer ${supabaseKey}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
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
  } catch (error) {
    console.error("Error logging token usage:", error);
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { repo, commitSha, taskDescription, taskId, workspaceId: requestWorkspaceId } = await req.json();

    if (!repo || !commitSha || !taskDescription) {
      throw new Error("Missing required parameters: repo, commitSha, or taskDescription");
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // Get workspace ID from request or user context
    let workspaceId = requestWorkspaceId;
    let secrets = null;
    
    if (!workspaceId) {
      const authHeader = req.headers.get("authorization");
      if (authHeader) {
        const token = authHeader.replace("Bearer ", "");
        const workspaceContext = await getWorkspaceContextFromToken(supabaseUrl, supabaseServiceKey, token);
        if (workspaceContext) {
          workspaceId = workspaceContext.workspaceId;
          secrets = workspaceContext.secrets;
        }
      }
    }

    if (!workspaceId) {
      throw new Error("Workspace ID is required");
    }

    // Get workspace secrets if not already loaded from context
    if (!secrets) {
      secrets = await getWorkspaceSecrets(supabaseUrl, supabaseServiceKey, workspaceId);
    }
    const gitProvider = determineGitProvider(secrets);

    if (!gitProvider) {
      throw new Error("No Git provider configured for this workspace");
    }

    // Get model settings from database (workspace-specific or global fallback)
    const settings = await getModelSettings(supabaseUrl, supabaseServiceKey, workspaceId);
    const modelName = settings?.model_name || "gpt-5.1-codex-max";
    const apiProvider = settings?.api_provider || "openai";

    console.log(`[start-verification] Using model: ${modelName}, provider: ${apiProvider}, git: ${gitProvider.type}`);
    console.log("[start-verification] Creating verification job for task:", taskId);

    // Create verification job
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

    console.log("[start-verification] Job created:", job.id);

    // Start background verification task
    const backgroundTask = async () => {
      try {
        console.log("[background] Starting verification for job:", job.id);

        // Update status to processing
        await supabase
          .from("verification_jobs")
          .update({ status: "processing", updated_at: new Date().toISOString() })
          .eq("id", job.id);

        const encodedRepo = encodeURIComponent(repo);
        let commitData: any;
        let diffs: any[];

        if (gitProvider.type === "gitlab") {
          // Fetch commit details from GitLab
          console.log("[background] Fetching commit details from GitLab...");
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
            throw new Error(`Failed to fetch diff: ${diffResponse.statusText}`);
          }

          diffs = await diffResponse.json();
        } else {
          // Fetch commit details from GitHub
          console.log("[background] Fetching commit details from GitHub...");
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

        console.log("[background] Fetching file contents for", diffs.length, "files...");

        // Fetch full file content for each changed file
        const fileContents = await Promise.all(
          diffs.map(async (diff: any) => {
            const filename = diff.new_path || diff.old_path;
            try {
              if (diff.deleted_file) {
                return {
                  filename,
                  status: "removed",
                  content: null,
                };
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
                    console.error(`[background] Base64 decode error for ${filename}:`, e);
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
                      console.error(`[background] Base64 decode error for ${filename}:`, e);
                    }
                  }
                }
              }

              return {
                filename,
                status: diff.new_file ? "added" : "modified",
                additions: diff.diff ? diff.diff.split("\n").filter((l: string) => l.startsWith("+")).length : 0,
                deletions: diff.diff ? diff.diff.split("\n").filter((l: string) => l.startsWith("-")).length : 0,
                content,
              };
            } catch (error) {
              console.error(`[background] Error fetching ${filename}:`, error);
              return {
                filename,
                status: diff.new_file ? "added" : "modified",
                content: null,
              };
            }
          }),
        );

        // Fetch previous verification history if taskId provided
        let verificationHistory: any[] = [];
        if (taskId) {
          const { data: taskData } = await supabase
            .from("tasks")
            .select("verification_history")
            .eq("id", taskId)
            .maybeSingle();

          if (taskData && taskData.verification_history) {
            verificationHistory = Array.isArray(taskData.verification_history)
              ? taskData.verification_history.slice(-2)
              : [];
          }
        }

        // Build prompt for AI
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
${taskDescription}

## Commit Information:
- SHA: ${commitSha}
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

        // Get the appropriate API key from workspace secrets
        const openaiKey = secrets.OPENAI_KEY;
        const deepseekKey = secrets.DEEPSEEK_API_KEY;

        if (apiProvider === "openai" && !openaiKey) {
          throw new Error("OPENAI_KEY is not configured for this workspace");
        }
        if (apiProvider === "deepseek" && !deepseekKey) {
          throw new Error("DEEPSEEK_API_KEY is not configured for this workspace");
        }

        let verificationResult: any;
        let tokenUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };

        if (apiProvider === "deepseek") {
          // DeepSeek API call
          console.log(`[background] Calling DeepSeek API with model: ${modelName}...`);

          const messages = [
            { role: "system", content: "You are a senior code reviewer. Respond only with valid JSON." },
            { role: "user", content: prompt },
          ];

          const deepseekResponse = await fetch("https://api.deepseek.com/chat/completions", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${deepseekKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: modelName,
              messages: messages,
              temperature: 0,
              max_tokens: 8000,
              response_format: { type: "json_object" },
            }),
          });

          if (!deepseekResponse.ok) {
            const errorText = await deepseekResponse.text();
            console.error("[background] DeepSeek API error:", errorText);
            throw new Error(`DeepSeek API error: ${deepseekResponse.statusText}`);
          }

          const deepseekData = await deepseekResponse.json();
          const responseText = deepseekData.choices?.[0]?.message?.content?.trim() || "";

          try {
            verificationResult = JSON.parse(responseText);
          } catch (parseError) {
            console.error("[background] Failed to parse DeepSeek response:", responseText);
            throw new Error("DeepSeek response is not valid JSON");
          }

          if (deepseekData.usage) {
            tokenUsage = {
              prompt_tokens: deepseekData.usage.prompt_tokens || 0,
              completion_tokens: deepseekData.usage.completion_tokens || 0,
              total_tokens: deepseekData.usage.total_tokens || 0,
            };
          }
        } else if (modelName === "gpt-5.1-codex-max") {
          // OpenAI Responses API for codex model
          console.log("[background] Calling OpenAI Responses API with gpt-5.1-codex-max...");

          const aiResponse = await fetch("https://api.openai.com/v1/responses", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${openaiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: "gpt-5.1-codex-max",
              max_output_tokens: 10000,
              reasoning: { effort: "low" },
              input: prompt,
              text: {
                format: {
                  type: "json_object",
                },
              },
            }),
          });

          if (!aiResponse.ok) {
            const errorText = await aiResponse.text();
            console.error("[background] OpenAI API error:", errorText);
            throw new Error(`OpenAI API error: ${aiResponse.statusText}`);
          }

          const aiData = await aiResponse.json();

          // Check for incomplete response
          if (aiData.status === "incomplete") {
            console.error("[background] Response incomplete:", {
              reason: aiData.incomplete_details?.reason,
            });
            throw new Error(`AI response incomplete: ${aiData.incomplete_details?.reason || "unknown reason"}`);
          }

          // Extract text from Responses API format
          let aiMessage = "";
          if (aiData.output && Array.isArray(aiData.output)) {
            const messageOutput = aiData.output.find((item: any) => item.type === "message");
            if (messageOutput && messageOutput.content) {
              const firstContent = messageOutput.content[0];
              aiMessage = firstContent?.text || firstContent?.output_text || "";
            }
          }

          if (!aiMessage) {
            throw new Error("No content in OpenAI response");
          }

          try {
            verificationResult = JSON.parse(aiMessage);
          } catch (parseError) {
            console.error("[background] Failed to parse AI response:", aiMessage);
            throw new Error("AI response is not valid JSON");
          }

          if (aiData.usage) {
            tokenUsage = {
              prompt_tokens: aiData.usage.input_tokens || 0,
              completion_tokens: aiData.usage.output_tokens || 0,
              total_tokens: aiData.usage.total_tokens || 0,
            };
          }
        } else {
          // OpenAI Chat Completions API for gpt-5-mini
          console.log(`[background] Calling OpenAI Chat Completions API with ${modelName}...`);

          const messages = [
            { role: "system", content: "You are a senior code reviewer. Respond only with valid JSON." },
            { role: "user", content: prompt },
          ];

          const aiResponse = await fetch("https://api.openai.com/v1/chat/completions", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${openaiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: modelName,
              messages: messages,
              max_completion_tokens: 8000,
              response_format: { type: "json_object" },
            }),
          });

          if (!aiResponse.ok) {
            const errorText = await aiResponse.text();
            console.error("[background] OpenAI API error:", errorText);
            throw new Error(`OpenAI API error: ${aiResponse.statusText}`);
          }

          const aiData = await aiResponse.json();
          const responseText = aiData.choices?.[0]?.message?.content?.trim() || "";

          try {
            verificationResult = JSON.parse(responseText);
          } catch (parseError) {
            console.error("[background] Failed to parse AI response:", responseText);
            throw new Error("AI response is not valid JSON");
          }

          if (aiData.usage) {
            tokenUsage = {
              prompt_tokens: aiData.usage.prompt_tokens || 0,
              completion_tokens: aiData.usage.completion_tokens || 0,
              total_tokens: aiData.usage.total_tokens || 0,
            };
          }
        }

        // Validate response structure
        if (
          typeof verificationResult.passed !== "boolean" ||
          typeof verificationResult.confidence !== "number" ||
          typeof verificationResult.feedback !== "string"
        ) {
          throw new Error("AI response missing required fields");
        }

        console.log("[background] Verification result:", {
          passed: verificationResult.passed,
          confidence: verificationResult.confidence,
        });

        // Log token usage
        await logTokenUsage(supabaseUrl, supabaseServiceKey, modelName, tokenUsage, workspaceId);
        console.log("[background] Token usage:", tokenUsage);

        // Update task if taskId provided
        if (taskId) {
          const newVerificationEntry = {
            timestamp: new Date().toISOString(),
            commit_sha: commitSha,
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
              commit_sha: commitSha,
              verification_history: updatedHistory,
              ai_verification_context: prompt,
              ai_full_response: { model: modelName, provider: apiProvider },
              ai_reasoning_summary: verificationResult,
              last_ai_verification_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            })
            .eq("id", taskId);

          console.log("[background] Task updated successfully");
        }

        // Update job status to completed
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
                sha: commitSha,
                message: commitData.message,
                author: commitData.author_name,
                date: commitData.authored_date,
              },
            },
            completed_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq("id", job.id);

        console.log("[background] Job completed successfully");
      } catch (error) {
        console.error("[background] Verification failed:", error);

        await supabase
          .from("verification_jobs")
          .update({
            status: "failed",
            error_message: error instanceof Error ? error.message : "Unknown error",
            completed_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq("id", job.id);
      }
    };

    // @ts-ignore: EdgeRuntime is available in Supabase Edge Functions
    if (typeof EdgeRuntime !== "undefined") {
      // @ts-ignore
      EdgeRuntime.waitUntil(backgroundTask());
    } else {
      backgroundTask();
    }

    return new Response(
      JSON.stringify({
        jobId: job.id,
        status: "pending",
        message: "Verification started in background",
      }),
      {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 202,
      },
    );
  } catch (error) {
    console.error("[start-verification] Error:", error);
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : "Unknown error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
