import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.56.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Documentation repo path in GitLab
const DOCUMENTATION_PROJECT = "Documentation";
const ACTION_KEY = "documentation_generation";

interface ModelSettings {
  model_name: string;
  api_provider: string;
  api_endpoint: string;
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
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number }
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

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const GITLAB_TOKEN = Deno.env.get("GITLAB_TOKEN");
  const GITLAB_URL = Deno.env.get("GITLAB_URL") || "https://git.swifttask.ru";
  const OPENAI_KEY = Deno.env.get("OPENAI_KEY");
  const DEEPSEEK_API_KEY = Deno.env.get("DEEPSEEK_API_KEY");
  const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  if (!GITLAB_TOKEN || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    console.error("Missing required environment variables");
    return new Response(JSON.stringify({ error: "Missing environment variables" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

  // Get model settings
  const modelSettings = await getModelSettings(supabase);
  const apiProvider = modelSettings?.api_provider || "openai";
  const modelName = modelSettings?.model_name || "gpt-5.1-codex-max";

  console.log(`Using provider: ${apiProvider}, model: ${modelName}`);

  // Check for required API key
  if (apiProvider === "openai" && !OPENAI_KEY) {
    return new Response(JSON.stringify({ error: "OPENAI_KEY not configured" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
  if (apiProvider === "deepseek" && !DEEPSEEK_API_KEY) {
    return new Response(JSON.stringify({ error: "DEEPSEEK_API_KEY not configured" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    // Get next pending item from queue
    const { data: queueItem, error: fetchError } = await supabase
      .from("documentation_queue")
      .select("*")
      .eq("status", "pending")
      .order("created_at", { ascending: true })
      .limit(1)
      .single();

    if (fetchError || !queueItem) {
      console.log("No pending items in queue");

      // Check if any job is complete (all items processed)
      const { data: runningJobs } = await supabase
        .from("documentation_updates")
        .select("id")
        .eq("status", "processing")
        .limit(10);

      for (const job of runningJobs || []) {
        const { data: pendingCount } = await supabase
          .from("documentation_queue")
          .select("id", { count: "exact", head: true })
          .eq("job_id", job.id)
          .eq("status", "pending");

        const { data: processingCount } = await supabase
          .from("documentation_queue")
          .select("id", { count: "exact", head: true })
          .eq("job_id", job.id)
          .eq("status", "processing");

        // If no pending or processing items, mark job as complete
        if (!pendingCount && !processingCount) {
          const { data: stats } = await supabase.from("documentation_queue").select("status").eq("job_id", job.id);

          const successCount = stats?.filter((s: any) => s.status === "success").length || 0;
          const errorCount = stats?.filter((s: any) => s.status === "error").length || 0;

          await supabase
            .from("documentation_updates")
            .update({
              status: "complete",
              files_success: successCount,
              files_error: errorCount,
              current_file: null,
              details: [
                { status: "complete", message: `Завершено: ${successCount} успешно, ${errorCount} с ошибками` },
              ],
            })
            .eq("id", job.id);

          console.log(`Job ${job.id} marked as complete`);

          // Trigger re-indexing if any success
          if (successCount > 0) {
            try {
              await fetch(`${SUPABASE_URL}/functions/v1/index-documentation`, {
                method: "POST",
                headers: {
                  Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
                  "Content-Type": "application/json",
                },
              });
              console.log("Triggered documentation re-indexing");
            } catch (e) {
              console.error("Failed to trigger re-indexing:", e);
            }
          }
        }
      }

      return new Response(JSON.stringify({ message: "No pending items" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    console.log(`Processing queue item: ${queueItem.file_path}`);

    // Mark as processing
    await supabase
      .from("documentation_queue")
      .update({ status: "processing", started_at: new Date().toISOString() })
      .eq("id", queueItem.id);

    // Update job status with current file
    await supabase
      .from("documentation_updates")
      .update({ current_file: queueItem.file_path })
      .eq("id", queueItem.job_id);

    let fileContent = queueItem.file_content;

    // Fetch file content if not cached
    if (!fileContent) {
      console.log("Fetching file content from GitLab...");
      
      // First, find the project by name
      const projectsResponse = await fetch(
        `${GITLAB_URL}/api/v4/projects?search=${encodeURIComponent(queueItem.repo_name)}&min_access_level=10`,
        {
          headers: {
            "PRIVATE-TOKEN": GITLAB_TOKEN,
            "Content-Type": "application/json",
          },
        }
      );

      if (!projectsResponse.ok) {
        throw new Error(`Failed to find project: ${projectsResponse.status}`);
      }

      const projects = await projectsResponse.json();
      const project = projects.find((p: any) => p.name === queueItem.repo_name);
      
      if (!project) {
        throw new Error(`Project not found: ${queueItem.repo_name}`);
      }

      const encodedPath = encodeURIComponent(queueItem.file_path);
      const contentResponse = await fetch(
        `${GITLAB_URL}/api/v4/projects/${project.id}/repository/files/${encodedPath}?ref=${queueItem.branch_name}`,
        {
          headers: {
            "PRIVATE-TOKEN": GITLAB_TOKEN,
            "Content-Type": "application/json",
          },
        }
      );

      if (!contentResponse.ok) {
        throw new Error(`Failed to fetch file content: ${contentResponse.status}`);
      }

      const fileData = await contentResponse.json();
      // UTF-8 safe base64 decoding
      try {
        const binary = atob(fileData.content.replace(/\n/g, ''));
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        fileContent = new TextDecoder('utf-8').decode(bytes);
      } catch (e) {
        console.error('Base64 decode error:', e);
        fileContent = '';
      }
    }

    console.log(`File content length: ${fileContent.length} chars`);

    // Generate documentation
    const documentation = await generateDocumentation(
      apiProvider,
      modelName,
      OPENAI_KEY || "",
      DEEPSEEK_API_KEY || "",
      queueItem.file_path,
      queueItem.repo_name,
      queueItem.branch_name,
      fileContent,
      supabase,
    );

    if (!documentation) {
      throw new Error("Failed to generate documentation");
    }

    console.log(`Generated documentation: ${documentation.length} chars`);

    // Write to documentation repo
    const docPath = `${queueItem.repo_name}/${queueItem.branch_name}/${queueItem.file_path}.Doc(1).txt`;
    const writeResult = await writeToDocumentationRepo(GITLAB_TOKEN, GITLAB_URL, docPath, documentation);

    if (!writeResult.success) {
      throw new Error(writeResult.error || "Failed to write to Documentation repo");
    }

    // Mark as success
    await supabase
      .from("documentation_queue")
      .update({
        status: "success",
        completed_at: new Date().toISOString(),
      })
      .eq("id", queueItem.id);

    // Update job progress
    await updateJobProgress(supabase, queueItem.job_id);

    console.log(`Successfully processed: ${queueItem.file_path}`);

    return new Response(JSON.stringify({ success: true, file: queueItem.file_path }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : "Unknown error";
    console.error("Error processing queue item:", errorMessage);

    // Try to update the failed item
    try {
      const { data: currentItem } = await supabase
        .from("documentation_queue")
        .select("id, job_id")
        .eq("status", "processing")
        .limit(1)
        .single();

      if (currentItem) {
        await supabase
          .from("documentation_queue")
          .update({
            status: "error",
            error_message: errorMessage,
            completed_at: new Date().toISOString(),
          })
          .eq("id", currentItem.id);

        await updateJobProgress(supabase, currentItem.job_id);
      }
    } catch (e) {
      console.error("Error updating failed item:", e);
    }

    return new Response(JSON.stringify({ error: errorMessage }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});

async function updateJobProgress(supabase: any, jobId: string) {
  const { data: items } = await supabase
    .from("documentation_queue")
    .select("status, file_path, repo_name, branch_name, error_message")
    .eq("job_id", jobId);

  if (!items) return;

  const successCount = items.filter((i: any) => i.status === "success").length;
  const errorCount = items.filter((i: any) => i.status === "error").length;
  const totalProcessed = successCount + errorCount;
  const totalFiles = items.length;

  const details = items
    .filter((i: any) => i.status === "success" || i.status === "error")
    .map((i: any) => ({
      repo: i.repo_name,
      branch: i.branch_name,
      filename: i.file_path,
      status: i.status,
      error_message: i.error_message,
    }));

  await supabase
    .from("documentation_updates")
    .update({
      files_processed: totalFiles,
      files_success: successCount,
      files_error: errorCount,
      details: [{ status: "processing", message: `Обработано ${totalProcessed}/${totalFiles} файлов` }, ...details],
    })
    .eq("id", jobId);
}

async function generateDocumentation(
  apiProvider: string,
  modelName: string,
  openaiKey: string,
  deepseekKey: string,
  filename: string,
  repo: string,
  branch: string,
  content: string,
  supabase: any,
): Promise<string | null> {
  console.log(`Generating documentation for ${filename} using ${apiProvider}/${modelName}...`);

  const systemPrompt = `Ты - технический писатель. Твоя задача - создать подробную документацию на русском языке для предоставленного кода.

Структура документации:
1. **Название файла и путь**
2. **Краткое описание** - что делает этот код (2-3 предложения)
3. **Основные компоненты**:
   - Классы и их методы
   - Функции и их параметры
   - Важные переменные и константы
4. **Логика работы** - пошаговое описание алгоритма
5. **Зависимости** - какие библиотеки и модули используются
6. **Примечания** - особенности реализации, потенциальные улучшения

Пиши чётко, структурировано, используй маркированные списки. Документация должна быть понятна разработчику, который не знаком с проектом.`;

  const userPrompt = `Создай документацию для следующего файла:

Репозиторий: ${repo}
Ветка: ${branch}
Файл: ${filename}

Код:
\`\`\`
${content}
\`\`\``;

  try {
    let documentation: string | null = null;
    let tokenUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };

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
            { role: "user", content: userPrompt },
          ],
          temperature: 0,
        }),
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error("DeepSeek API error:", errorText);
        return null;
      }

      const data = await response.json();
      documentation = data.choices?.[0]?.message?.content || null;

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
              { role: "user", content: userPrompt },
            ],
            text: { format: { type: "text" } },
            reasoning: { effort: "high" },
            max_output_tokens: 8000,
          }),
        });

        if (!response.ok) {
          const errorText = await response.text();
          console.error("OpenAI API error:", errorText);
          return null;
        }

        const data = await response.json();

        // Extract message from responses API format
        const messageOutput = data.output?.find((o: any) => o.type === "message");
        if (messageOutput?.content?.[0]?.text) {
          documentation = messageOutput.content[0].text;
        }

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
              { role: "user", content: userPrompt },
            ],
            max_completion_tokens: 8000,
          }),
        });

        if (!response.ok) {
          const errorText = await response.text();
          console.error("OpenAI API error:", errorText);
          return null;
        }

        const data = await response.json();
        documentation = data.choices?.[0]?.message?.content || null;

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

    return documentation;
  } catch (error) {
    console.error("Error calling AI API:", error);
    return null;
  }
}

async function writeToDocumentationRepo(
  token: string,
  gitlabUrl: string,
  path: string,
  content: string,
): Promise<{ success: boolean; error?: string }> {
  console.log(`Writing to Documentation repo: ${path}`);

  try {
    // Find Documentation project
    const projectsResponse = await fetch(
      `${gitlabUrl}/api/v4/projects?search=${encodeURIComponent(DOCUMENTATION_PROJECT)}&min_access_level=10`,
      {
        headers: {
          "PRIVATE-TOKEN": token,
          "Content-Type": "application/json",
        },
      }
    );

    if (!projectsResponse.ok) {
      return { success: false, error: `Failed to find Documentation project: ${projectsResponse.status}` };
    }

    const projects = await projectsResponse.json();
    const docProject = projects.find((p: any) => p.name === DOCUMENTATION_PROJECT);

    if (!docProject) {
      return { success: false, error: "Documentation project not found" };
    }

    const encodedPath = encodeURIComponent(path);

    // Check if file exists
    const existsResponse = await fetch(
      `${gitlabUrl}/api/v4/projects/${docProject.id}/repository/files/${encodedPath}?ref=main`,
      {
        headers: {
          "PRIVATE-TOKEN": token,
          "Content-Type": "application/json",
        },
      }
    );

    const fileExists = existsResponse.ok;

    // Create or update file
    const method = fileExists ? "PUT" : "POST";
    const response = await fetch(
      `${gitlabUrl}/api/v4/projects/${docProject.id}/repository/files/${encodedPath}`,
      {
        method,
        headers: {
          "PRIVATE-TOKEN": token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          branch: "main",
          content: content,
          commit_message: `Update documentation for ${path}`,
          encoding: "text",
        }),
      }
    );

    if (!response.ok) {
      const errorText = await response.text();
      console.error("GitLab API error:", errorText);
      return { success: false, error: `GitLab error: ${response.status}` };
    }

    return { success: true };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : "Unknown error";
    return { success: false, error: errorMessage };
  }
}
