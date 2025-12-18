import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.56.0";
import { getWorkspaceSecrets, getWorkspaceContextFromToken } from "../_shared/workspace-utils.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const ACTION_KEY = 'tasks_knowledge_chat';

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
            'apikey': supabaseKey,
            'Authorization': `Bearer ${supabaseKey}`,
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
          'apikey': supabaseKey,
          'Authorization': `Bearer ${supabaseKey}`,
        },
      }
    );
    
    if (!response.ok) return null;
    const data = await response.json();
    return data[0] || null;
  } catch (error) {
    console.error('Error fetching model settings:', error);
    return null;
  }
}

async function logTokenUsage(
  supabaseUrl: string,
  supabaseKey: string,
  modelName: string,
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number },
  workspaceId?: string
): Promise<void> {
  try {
    const body: Record<string, any> = {
      action_key: ACTION_KEY,
      model_name: modelName,
      prompt_tokens: usage.prompt_tokens,
      completion_tokens: usage.completion_tokens,
      total_tokens: usage.total_tokens,
    };
    
    if (workspaceId) {
      body.workspace_id = workspaceId;
    }

    await fetch(`${supabaseUrl}/rest/v1/token_usage_logs`, {
      method: 'POST',
      headers: {
        'apikey': supabaseKey,
        'Authorization': `Bearer ${supabaseKey}`,
        'Content-Type': 'application/json',
        'Prefer': 'return=minimal',
      },
      body: JSON.stringify(body),
    });
  } catch (error) {
    console.error('Error logging token usage:', error);
  }
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { question, chatHistory, startDate, endDate, workspaceId: requestWorkspaceId } = await req.json();

    if (!question || typeof question !== "string") {
      return new Response(JSON.stringify({ error: "Question is required" }), {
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

    // Get model settings from database (workspace-specific or global fallback)
    const settings = await getModelSettings(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, workspaceId);
    const modelName = settings?.model_name || 'gpt-5-mini';
    const apiProvider = settings?.api_provider || 'openai';
    
    console.log(`Using model: ${modelName}, provider: ${apiProvider}`);

    // Get the appropriate API key from workspace secrets
    const OPENAI_KEY = secrets.OPENAI_KEY;
    const DEEPSEEK_API_KEY = secrets.DEEPSEEK_API_KEY;

    if (apiProvider === 'openai' && !OPENAI_KEY) {
      console.error("Missing OPENAI_KEY in workspace secrets");
      return new Response(JSON.stringify({ error: "Server configuration error" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (apiProvider === 'deepseek' && !DEEPSEEK_API_KEY) {
      console.error("Missing DEEPSEEK_API_KEY in workspace secrets");
      return new Response(JSON.stringify({ error: "Server configuration error" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    console.log("Fetching tasks for knowledge base...");
    if (startDate) console.log("Start date:", startDate);
    if (endDate) console.log("End date:", endDate);

    // Fetch tasks with optional date filtering - filter by workspace
    let query = supabase.from("tasks").select(`
        id,
        title,
        description,
        status,
        estimated_hours,
        assigned_to,
        assigned_by,
        created_at,
        completed_at,
        deadline,
        github_repo,
        commit_sha,
        branch,
        code_review_passed,
        ai_verification_context
      `)
      .eq("workspace_id", workspaceId);

    if (startDate) {
      query = query.gte("created_at", startDate);
    }
    if (endDate) {
      query = query.lte("created_at", `${endDate}T23:59:59`);
    }

    query = query.order("created_at", { ascending: false });

    const { data: tasks, error: tasksError } = await query;

    if (tasksError) {
      console.error("Error fetching tasks:", tasksError);
      return new Response(JSON.stringify({ error: "Failed to fetch tasks" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Fetch profiles only for workspace members to prevent data leakage
    const { data: workspaceMembers } = await supabase
      .from("workspace_members")
      .select("user_id")
      .eq("workspace_id", workspaceId);

    const memberUserIds = workspaceMembers?.map(m => m.user_id) || [];

    const { data: profiles, error: profilesError } = await supabase
      .from("profiles")
      .select("user_id, username, full_name")
      .in("user_id", memberUserIds.length > 0 ? memberUserIds : ['00000000-0000-0000-0000-000000000000']);

    if (profilesError) {
      console.error("Error fetching profiles:", profilesError);
    }

    const profilesMap: Record<string, { username: string; full_name?: string }> = {};
    profiles?.forEach((p) => {
      profilesMap[p.user_id] = {
        username: p.username || "Unknown",
        full_name: p.full_name || undefined,
      };
    });

    console.log(`Found ${tasks?.length || 0} tasks`);

    // Format tasks context for LLM
    const tasksContext = (tasks || [])
      .map((task, idx) => {
        const assignedToUser = task.assigned_to ? profilesMap[task.assigned_to] : null;
        const assignedByUser = task.assigned_by ? profilesMap[task.assigned_by] : null;

        return `
Задача ${idx + 1}:
- Название: ${task.title}
- Описание: ${task.description || "Нет описания"}
- Статус: Выполнено! Теперь описание таска - это документация по работе сервисов, которые в описании описаны
${task.ai_verification_context ? `- Контекст верификации AI:\n${task.ai_verification_context}` : ""}
`;
      })
      .join("\n---\n");

    const systemPrompt = `Ты - ассистент для администраторов системы управления задачами. Твоя роль - помогать администраторам находить информацию о задачах и работе сотрудников.

У тебя есть доступ ко всем задачам в системе. Отвечай на вопросы администраторов точно и информативно.

КОНТЕКСТ ЗАДАЧ:
${tasksContext}

ИНСТРУКЦИИ:
- Отвечай на русском языке
- Будь конкретным и точным
- Используй данные из задач для обоснования ответов
- Если спрашивают "кто делал X", найди задачи, связанные с темой X
- Помогай вспомнить детали прошлых задач и решений
- Если не можешь найти информацию, честно об этом скажи`;

    // Build conversation messages
    const messages = [
      { role: "system", content: systemPrompt },
      ...(chatHistory || []),
      { role: "user", content: question },
    ];

    let answer = '';
    let tokenUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };

    if (apiProvider === 'deepseek') {
      console.log(`Calling DeepSeek API with model: ${modelName}...`);
      
      const deepseekResponse = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${DEEPSEEK_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: modelName,
          messages: messages,
          temperature: 0,
          max_tokens: 4000,
        }),
      });

      if (!deepseekResponse.ok) {
        const errorText = await deepseekResponse.text();
        console.error('DeepSeek API error:', deepseekResponse.status, errorText);
        return new Response(JSON.stringify({ error: "AI chat failed" }), {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const deepseekData = await deepseekResponse.json();
      answer = deepseekData.choices?.[0]?.message?.content?.trim() || '';
      
      if (deepseekData.usage) {
        tokenUsage = {
          prompt_tokens: deepseekData.usage.prompt_tokens || 0,
          completion_tokens: deepseekData.usage.completion_tokens || 0,
          total_tokens: deepseekData.usage.total_tokens || 0,
        };
      }
    } else if (modelName === 'gpt-5.1-codex-max') {
      console.log("Calling OpenAI Responses API with gpt-5.1-codex-max...");

      const openaiResponse = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${OPENAI_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "gpt-5.1-codex-max",
          max_output_tokens: 4000,
          reasoning: { effort: "low" },
          input: messages,
        }),
      });

      if (!openaiResponse.ok) {
        const errorText = await openaiResponse.text();
        console.error("OpenAI API error:", openaiResponse.status, errorText);
        return new Response(JSON.stringify({ error: "AI chat failed" }), {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const openaiData = await openaiResponse.json();

      if (openaiData.status === "incomplete") {
        console.warn("Response incomplete:", openaiData.incomplete_reason);
      }

      if (openaiData.output && Array.isArray(openaiData.output)) {
        const messageOutput = openaiData.output.find((item: any) => item.type === "message");
        if (messageOutput && messageOutput.content) {
          const firstContent = messageOutput.content[0];
          answer = firstContent?.text || firstContent?.output_text || "";
        }
      }

      if (openaiData.usage) {
        tokenUsage = {
          prompt_tokens: openaiData.usage.input_tokens || 0,
          completion_tokens: openaiData.usage.output_tokens || 0,
          total_tokens: openaiData.usage.total_tokens || 0,
        };
      }
    } else {
      console.log(`Calling OpenAI Chat Completions API with ${modelName}...`);

      const openaiResponse = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${OPENAI_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: modelName,
          messages: messages,
          max_completion_tokens: 4000,
        }),
      });

      if (!openaiResponse.ok) {
        const errorText = await openaiResponse.text();
        console.error("OpenAI API error:", openaiResponse.status, errorText);
        return new Response(JSON.stringify({ error: "AI chat failed" }), {
          status: 500,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const openaiData = await openaiResponse.json();
      answer = openaiData.choices?.[0]?.message?.content?.trim() || '';

      if (openaiData.usage) {
        tokenUsage = {
          prompt_tokens: openaiData.usage.prompt_tokens || 0,
          completion_tokens: openaiData.usage.completion_tokens || 0,
          total_tokens: openaiData.usage.total_tokens || 0,
        };
      }
    }

    if (!answer) {
      console.error("Failed to extract answer from response");
      answer = "Не удалось получить ответ";
    }

    // Log token usage with workspace_id
    await logTokenUsage(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, modelName, tokenUsage, workspaceId);
    console.log("Token usage:", tokenUsage);

    return new Response(JSON.stringify({ answer }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("Error in tasks-knowledge-chat:", error);
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : "Unknown error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
