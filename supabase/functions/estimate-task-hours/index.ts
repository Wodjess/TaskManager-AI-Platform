import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getWorkspaceSecrets, getWorkspaceContextFromToken } from "../_shared/workspace-utils.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const ACTION_KEY = "task_hours_estimation";

interface ModelSettings {
  model_name: string;
  api_provider: string;
  api_endpoint: string;
}

async function getModelSettings(supabase: any, workspaceId?: string): Promise<ModelSettings | null> {
  try {
    // First try workspace-specific settings
    if (workspaceId) {
      const { data: workspaceData, error: workspaceError } = await supabase
        .from("ai_model_settings")
        .select("model_name, api_provider, api_endpoint")
        .eq("action_key", ACTION_KEY)
        .eq("workspace_id", workspaceId)
        .single();
      
      if (!workspaceError && workspaceData) {
        console.log(`Using workspace-specific model settings for ${ACTION_KEY}`);
        return workspaceData;
      }
    }

    // Fallback to global settings
    const { data, error } = await supabase
      .from("ai_model_settings")
      .select("model_name, api_provider, api_endpoint")
      .eq("action_key", ACTION_KEY)
      .is("workspace_id", null)
      .single();
    
    if (error || !data) return null;
    console.log(`Using global model settings for ${ACTION_KEY}`);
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
  workspaceId?: string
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

const FEW_SHOT_EXAMPLE = `Пример оценки:
Задача: Создать микросервис для отслеживания просрочки товаров с интеграцией внешних API, FEFO-алгоритмом, кэшированием и тестами.
Оценка: 18 часов (API интеграции: 4ч, нормализация данных: 5ч, кэш: 4ч, FEFO-алгоритм: 6ч, тесты: 3ч)`;

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { title, description, taskId, workspaceId: requestWorkspaceId } = await req.json();

    if (!title) {
      return new Response(
        JSON.stringify({ error: "Title is required" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      throw new Error("Supabase credentials not configured");
    }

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
      return new Response(
        JSON.stringify({ error: "Workspace ID is required" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Get workspace secrets if not already loaded from context
    if (!secrets) {
      secrets = await getWorkspaceSecrets(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, workspaceId);
    }

    // Get model settings with workspace context
    const modelSettings = await getModelSettings(supabase, workspaceId);
    const apiProvider = modelSettings?.api_provider || "openai";
    const modelName = modelSettings?.model_name || "gpt-5-mini";

    console.log(`Estimating hours for task using ${apiProvider}/${modelName}:`, { title, description });

    // Get API keys from workspace secrets
    const OPENAI_KEY = secrets.OPENAI_KEY;
    const DEEPSEEK_API_KEY = secrets.DEEPSEEK_API_KEY;

    // Check for required API key
    if (apiProvider === "openai" && !OPENAI_KEY) {
      return new Response(
        JSON.stringify({ error: "OPENAI_KEY not configured for this workspace" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
    if (apiProvider === "deepseek" && !DEEPSEEK_API_KEY) {
      return new Response(
        JSON.stringify({ error: "DEEPSEEK_API_KEY not configured for this workspace" }),
        { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const systemPrompt = `Ты эксперт по оценке времени выполнения задач. Твоя задача - проанализировать задачу и оценить, сколько часов потребуется специалисту для её выполнения.

Учитывай:
- Сложность задачи
- Необходимые технические навыки
- Возможные подзадачи
- Тестирование и отладку
- Документирование (если требуется)

Специалист работает эффективно и использует AI-инструменты для ускорения разработки.

${FEW_SHOT_EXAMPLE}`;

    const userPrompt = `Оцени время выполнения этой задачи:
Название: ${title}
${description ? `Описание: ${description}` : ""}

Ответь числом - сколько часов затратит сотрудник.`;

    let estimatedHours = 0;
    let tokenUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };

    if (apiProvider === "deepseek") {
      const response = await fetch("https://api.deepseek.com/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${DEEPSEEK_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: modelName,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
          temperature: 0,
          tools: [
            {
              type: "function",
              function: {
                name: "estimate_hours",
                description: "Return estimated hours to complete the task",
                parameters: {
                  type: "object",
                  properties: {
                    hours: {
                      type: "number",
                      description: "Estimated hours to complete the task (can be decimal)",
                    },
                  },
                  required: ["hours"],
                },
              },
            },
          ],
          tool_choice: { type: "function", function: { name: "estimate_hours" } },
        }),
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error("DeepSeek API error:", response.status, errorText);
        
        if (response.status === 429) {
          return new Response(
            JSON.stringify({ error: "Превышен лимит запросов. Попробуйте позже." }),
            { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }

        return new Response(
          JSON.stringify({ error: "AI API error" }),
          { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      const data = await response.json();
      const toolCall = data.choices?.[0]?.message?.tool_calls?.[0];
      if (!toolCall || toolCall.function.name !== "estimate_hours") {
        throw new Error("Invalid AI response format");
      }

      const args = JSON.parse(toolCall.function.arguments);
      estimatedHours = args.hours;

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
            Authorization: `Bearer ${OPENAI_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: "gpt-5.1-codex-max",
            input: [
              { role: "system", content: systemPrompt + "\n\nОтветь в формате JSON: {\"hours\": <число>}" },
              { role: "user", content: userPrompt },
            ],
            reasoning: { effort: "low" },
            max_output_tokens: 1000,
            text: { format: { type: "json_object" } },
          }),
        });

        if (!response.ok) {
          const errorText = await response.text();
          console.error("OpenAI API error:", response.status, errorText);
          
          if (response.status === 429) {
            return new Response(
              JSON.stringify({ error: "Превышен лимит запросов OpenAI. Попробуйте позже." }),
              { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } }
            );
          }

          return new Response(
            JSON.stringify({ error: "OpenAI API error" }),
            { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }

        const data = await response.json();
        const messageOutput = data.output?.find((o: any) => o.type === "message");
        const content = messageOutput?.content?.[0]?.text || "{}";
        const parsed = JSON.parse(content);
        estimatedHours = parsed.hours || 0;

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
            Authorization: `Bearer ${OPENAI_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: modelName,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: userPrompt },
            ],
            max_completion_tokens: 1000,
            tools: [
              {
                type: "function",
                function: {
                  name: "estimate_hours",
                  description: "Return estimated hours to complete the task",
                  parameters: {
                    type: "object",
                    properties: {
                      hours: {
                        type: "number",
                        description: "Estimated hours to complete the task (can be decimal)",
                      },
                    },
                    required: ["hours"],
                    additionalProperties: false,
                  },
                },
              },
            ],
            tool_choice: { type: "function", function: { name: "estimate_hours" } },
          }),
        });

        if (!response.ok) {
          const errorText = await response.text();
          console.error("OpenAI API error:", response.status, errorText);
          
          if (response.status === 429) {
            return new Response(
              JSON.stringify({ error: "Превышен лимит запросов OpenAI. Попробуйте позже." }),
              { status: 429, headers: { ...corsHeaders, "Content-Type": "application/json" } }
            );
          }
          
          if (response.status === 401) {
            return new Response(
              JSON.stringify({ error: "Ошибка авторизации OpenAI. Проверьте API ключ." }),
              { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
            );
          }

          return new Response(
            JSON.stringify({ error: "OpenAI API error" }),
            { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }

        const data = await response.json();
        const toolCall = data.choices?.[0]?.message?.tool_calls?.[0];
        if (!toolCall || toolCall.function.name !== "estimate_hours") {
          throw new Error("Invalid AI response format");
        }

        const args = JSON.parse(toolCall.function.arguments);
        estimatedHours = args.hours;

        if (data.usage) {
          tokenUsage = {
            prompt_tokens: data.usage.prompt_tokens || 0,
            completion_tokens: data.usage.completion_tokens || 0,
            total_tokens: data.usage.total_tokens || 0,
          };
        }
      }
    }

    // Log token usage with workspace_id
    await logTokenUsage(supabase, modelName, tokenUsage, workspaceId);

    console.log("Estimated hours:", estimatedHours);

    return new Response(
      JSON.stringify({ 
        hours: estimatedHours,
        taskId 
      }),
      {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (error) {
    console.error("Error in estimate-task-hours function:", error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : "Unknown error" }),
      {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  }
});
