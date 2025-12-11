import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";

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
      throw new Error("Missing required parameters: repo, commitSha, or taskDescription");
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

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

        // Get GitLab token
        const gitlabToken = Deno.env.get("GITLAB_TOKEN");
        const gitlabUrl = Deno.env.get("GITLAB_URL") || "https://git.swifttask.ru";
        
        if (!gitlabToken) {
          throw new Error("GITLAB_TOKEN is not configured");
        }

        const encodedRepo = encodeURIComponent(repo);

        // Fetch commit details from GitLab
        console.log("[background] Fetching commit details...");
        const commitResponse = await fetch(
          `${gitlabUrl}/api/v4/projects/${encodedRepo}/repository/commits/${commitSha}`,
          {
            headers: {
              "PRIVATE-TOKEN": gitlabToken,
              "Content-Type": "application/json",
            },
          }
        );

        if (!commitResponse.ok) {
          throw new Error(`Failed to fetch commit: ${commitResponse.statusText}`);
        }

        const commitData = await commitResponse.json();

        // Fetch commit diff to get changed files
        const diffResponse = await fetch(
          `${gitlabUrl}/api/v4/projects/${encodedRepo}/repository/commits/${commitSha}/diff`,
          {
            headers: {
              "PRIVATE-TOKEN": gitlabToken,
              "Content-Type": "application/json",
            },
          }
        );

        if (!diffResponse.ok) {
          throw new Error(`Failed to fetch diff: ${diffResponse.statusText}`);
        }

        const diffs = await diffResponse.json();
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

              const encodedPath = encodeURIComponent(filename);
              const contentResponse = await fetch(
                `${gitlabUrl}/api/v4/projects/${encodedRepo}/repository/files/${encodedPath}?ref=${commitSha}`,
                {
                  headers: {
                    "PRIVATE-TOKEN": gitlabToken,
                    "Content-Type": "application/json",
                  },
                }
              );

              if (!contentResponse.ok) {
                console.warn(`[background] Could not fetch content for ${filename}`);
                return {
                  filename,
                  status: diff.new_file ? "added" : "modified",
                  content: null,
                };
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
                console.error(`[background] Base64 decode error for ${filename}:`, e);
                content = '';
              }

              return {
                filename,
                status: diff.new_file ? "added" : "modified",
                additions: diff.diff ? diff.diff.split('\n').filter((l: string) => l.startsWith('+')).length : 0,
                deletions: diff.diff ? diff.diff.split('\n').filter((l: string) => l.startsWith('-')).length : 0,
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
          })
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
`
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
`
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
Analyze the code changes and provide a detailed assessment. You MUST respond with a valid JSON object in this exact format:

{
  "passed": boolean,
  "confidence": number (0-100),
  "feedback": "string with detailed explanation",
  "issues": ["array", "of", "specific", "issues", "found"]
}

Be thorough but fair. Consider:
1. Does the code implement what the task description requires?
2. Are there any bugs or logic errors?
3. Does the code follow best practices?
4. Are edge cases handled?
5. Is the code maintainable and readable?`;

        console.log("[background] Calling OpenAI API...");

        const openaiKey = Deno.env.get("OPENAI_KEY");
        if (!openaiKey) {
          throw new Error("OPENAI_KEY is not configured");
        }

        const aiResponse = await fetch("https://api.openai.com/v1/responses", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${openaiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: "gpt-5.1-codex-max",
            max_output_tokens: 16000,
            reasoning: { effort: "high" },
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
        console.log("[background] AI response received");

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

        let verificationResult;
        try {
          verificationResult = JSON.parse(aiMessage);
        } catch (parseError) {
          console.error("[background] Failed to parse AI response:", aiMessage);
          throw new Error("AI response is not valid JSON");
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
              ai_full_response: aiData,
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
      }
    );
  } catch (error) {
    console.error("[start-verification] Error:", error);
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : "Unknown error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
