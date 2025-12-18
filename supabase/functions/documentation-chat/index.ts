import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.56.0";
import { getWorkspaceContextFromToken } from '../_shared/workspace-utils.ts';

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const ACTION_KEY = "documentation_chat";

interface ModelSettings {
  model_name: string;
  api_provider: string;
}

async function getModelSettings(supabaseUrl: string, supabaseKey: string, workspaceId?: string): Promise<ModelSettings | null> {
  return getModelSettingsForAction(supabaseUrl, supabaseKey, ACTION_KEY, workspaceId);
}

async function getModelSettingsForAction(
  supabaseUrl: string,
  supabaseKey: string,
  actionKey: string,
  workspaceId?: string,
): Promise<ModelSettings | null> {
  try {
    // First try to find workspace-specific settings
    if (workspaceId) {
      const wsResponse = await fetch(
        `${supabaseUrl}/rest/v1/ai_model_settings?action_key=eq.${actionKey}&workspace_id=eq.${workspaceId}&select=model_name,api_provider`,
        {
          headers: {
            Authorization: `Bearer ${supabaseKey}`,
            apikey: supabaseKey,
            "Content-Type": "application/json",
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
      `${supabaseUrl}/rest/v1/ai_model_settings?action_key=eq.${actionKey}&workspace_id=is.null&select=model_name,api_provider`,
      {
        headers: {
          Authorization: `Bearer ${supabaseKey}`,
          apikey: supabaseKey,
          "Content-Type": "application/json",
        },
      },
    );
    if (!response.ok) return null;
    const data = await response.json();
    return data[0] || null;
  } catch {
    return null;
  }
}

async function logTokenUsage(
  supabaseUrl: string,
  supabaseKey: string,
  modelName: string,
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number },
  workspaceId?: string | null,
): Promise<void> {
  return logTokenUsageForAction(supabaseUrl, supabaseKey, ACTION_KEY, modelName, usage, workspaceId);
}

async function logTokenUsageForAction(
  supabaseUrl: string,
  supabaseKey: string,
  actionKey: string,
  modelName: string,
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number },
  workspaceId?: string | null,
): Promise<void> {
  try {
    const body: any = {
      action_key: actionKey,
      model_name: modelName,
      prompt_tokens: usage.prompt_tokens,
      completion_tokens: usage.completion_tokens,
      total_tokens: usage.total_tokens,
    };
    if (workspaceId) {
      body.workspace_id = workspaceId;
    }
    
    await fetch(`${supabaseUrl}/rest/v1/token_usage_logs`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${supabaseKey}`,
        apikey: supabaseKey,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      body: JSON.stringify(body),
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
    const { question, chatHistory, workspaceId } = await req.json();

    if (!question || typeof question !== "string") {
      return new Response(JSON.stringify({ error: "Question is required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    
    console.log(`Processing question for workspace: ${workspaceId}`);

    const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      console.error("Missing Supabase environment variables");
      return new Response(JSON.stringify({ error: "Server configuration error" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Try to get workspace context from user token
    let OPENAI_KEY: string | null = null;
    let DEEPSEEK_API_KEY: string | null = null;
    const authHeader = req.headers.get('Authorization');
    
    if (authHeader) {
      const token = authHeader.replace('Bearer ', '');
      const context = await getWorkspaceContextFromToken(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, token);
      if (context) {
        OPENAI_KEY = context.secrets.OPENAI_KEY || null;
        DEEPSEEK_API_KEY = context.secrets.DEEPSEEK_API_KEY || null;
        console.log('Using workspace secrets');
      }
    }

    // Fall back to global env
    if (!OPENAI_KEY) {
      OPENAI_KEY = Deno.env.get("OPENAI_KEY") || null;
    }
    if (!DEEPSEEK_API_KEY) {
      DEEPSEEK_API_KEY = Deno.env.get("DEEPSEEK_API_KEY") || null;
    }

    if (!OPENAI_KEY) {
      console.error("Missing OPENAI_KEY (required for embeddings)");
      return new Response(JSON.stringify({ error: "Server configuration error" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    console.log("Processing question:", question);

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    // Get model settings (workspace-specific or global fallback)
    const modelSettings = await getModelSettings(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, workspaceId);
    const provider = modelSettings?.api_provider || "openai";
    const model = modelSettings?.model_name || "gpt-5.1-codex-max";

    console.log(`Using provider: ${provider}, model: ${model}`);

    // Get query expansion model settings (workspace-specific or global fallback)
    const expansionSettings = await getModelSettingsForAction(
      SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY,
      "documentation_query_expansion",
      workspaceId,
    );
    const expansionProvider = expansionSettings?.api_provider || "openai";
    const expansionModel = expansionSettings?.model_name || "gpt-5-mini";

    console.log(`Query expansion using: ${expansionProvider}/${expansionModel}`);

    // Expand query with synonyms
    console.log("Expanding query with synonyms...");

    const expansionMessages = [
      {
        role: "system",
        content:
          "Ты помогаешь улучшить поиск по документации. Перефразируй запрос пользователя 3-5 разными способами, используя синонимы и альтернативные формулировки. Верни только переформулировки, каждую с новой строки, без нумерации и дополнительных комментариев.",
      },
      { role: "user", content: question },
    ];

    let expandedQuery = question;
    let expansionUsage: any = null;

    if (expansionProvider === "deepseek") {
      if (DEEPSEEK_API_KEY) {
        const expansionResponse = await fetch("https://api.deepseek.com/chat/completions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${DEEPSEEK_API_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: expansionModel,
            messages: expansionMessages,
            max_tokens: 300,
            temperature: 0,
          }),
        });

        if (expansionResponse.ok) {
          const expansionData = await expansionResponse.json();
          const synonyms = expansionData?.choices?.[0]?.message?.content || "";
          expandedQuery = `${question}\n${synonyms}`;
          expansionUsage = expansionData.usage;
          console.log("Query expanded with synonyms (DeepSeek)");
        }
      }
    } else {
      const expansionResponse = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${OPENAI_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: expansionModel,
          messages: expansionMessages,
          max_completion_tokens: 300,
        }),
      });

      if (expansionResponse.ok) {
        const expansionData = await expansionResponse.json();
        const synonyms = expansionData?.choices?.[0]?.message?.content || "";
        expandedQuery = `${question}\n${synonyms}`;
        expansionUsage = expansionData.usage;
        console.log("Query expanded with synonyms (OpenAI)");
      }
    }

    // Log query expansion token usage
    if (expansionUsage) {
      await logTokenUsageForAction(
        SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY,
        "documentation_query_expansion",
        expansionModel,
        {
          prompt_tokens: expansionUsage.prompt_tokens || 0,
          completion_tokens: expansionUsage.completion_tokens || 0,
          total_tokens: expansionUsage.total_tokens || 0,
        },
        workspaceId,
      );
    }

    // Create embedding
    console.log("Creating embedding for question...");
    const embeddingResponse = await fetch("https://api.openai.com/v1/embeddings", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${OPENAI_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "text-embedding-3-large",
        dimensions: 1536,
        input: expandedQuery,
      }),
    });

    if (!embeddingResponse.ok) {
      const errorText = await embeddingResponse.text();
      console.error("OpenAI embeddings API error:", errorText);
      return new Response(JSON.stringify({ error: "Failed to create question embedding" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const embeddingData = await embeddingResponse.json();
    const questionEmbedding = embeddingData.data[0].embedding;

    // Perform semantic search with workspace filtering
    console.log("Performing semantic search...");
    const embeddingString = `[${questionEmbedding.join(",")}]`;

    const { data: semanticMatches, error: searchError } = await supabase.rpc("match_documents", {
      query_embedding_text: embeddingString,
      match_threshold: 0,
      match_count: 10,
      p_workspace_id: workspaceId || null,
    });

    if (searchError) {
      console.error("Semantic search error:", JSON.stringify(searchError));
    }

    console.log(`Semantic search found ${semanticMatches?.length || 0} documents`);

    // Keyword search
    const keywords = question
      .toLowerCase()
      .replace(/[^a-zа-яё0-9\s]/gi, " ")
      .split(/\s+/)
      .filter((word) => word.length > 3)
      .filter((word) => !["как", "что", "где", "когда", "почему", "зачем", "какой", "какая", "какие"].includes(word))
      .slice(0, 10);

    // Keyword search with workspace filtering
    let keywordMatches: any[] = [];
    if (keywords.length > 0) {
      const keywordQuery = keywords.map((kw) => `content.ilike.%${kw}%`).join(",");
      
      let query = supabase
        .from("documentation_embeddings")
        .select("file_path, content")
        .or(keywordQuery)
        .limit(1);
      
      if (workspaceId) {
        query = query.eq('workspace_id', workspaceId);
      }
      
      const { data: kwDocs } = await query;

      if (kwDocs) {
        keywordMatches = kwDocs.map((doc) => ({
          ...doc,
          similarity: 0.3,
          match_type: "keyword",
        }));
      }
    }

    // Combine results
    const allMatches = [...(semanticMatches || []), ...keywordMatches];
    const uniqueDocs = new Map();

    for (const doc of allMatches) {
      const existing = uniqueDocs.get(doc.file_path);
      if (!existing || doc.similarity > existing.similarity) {
        uniqueDocs.set(doc.file_path, doc);
      }
    }

    const relevantDocs = Array.from(uniqueDocs.values())
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 11);

    console.log(`Final result: ${relevantDocs.length} unique documents`);

    // Build context
    const docsContext = (relevantDocs || [])
      .map(
        (doc, idx) => `
Документ ${idx + 1} (${doc.file_path}):
${doc.content}
`,
      )
      .join("\n---\n");

    const systemPrompt = `Ты - ассистент для поиска информации в документации проектов. Твоя задача - отвечать на вопросы пользователей, используя только информацию из предоставленной документации.

КОНТЕКСТ ДОКУМЕНТАЦИИ:
${docsContext}

ИНСТРУКЦИИ:
- Отвечай на русском языке
- Используй ТОЛЬКО информацию из предоставленных документов
- Если информации недостаточно для ответа, честно об этом скажи
- Указывай источник информации (название файла документации)
- Будь конкретным и точным
- Если в документации есть примеры кода или конфигураций, приводи их в ответе`;

    const messages = [
      { role: "system", content: systemPrompt },
      ...(chatHistory || []),
      { role: "user", content: question },
    ];

    console.log(`Calling AI (${provider}/${model})...`);

    let answer = "";
    let usage: any = null;

    if (provider === "deepseek") {
      if (!DEEPSEEK_API_KEY) {
        throw new Error("DEEPSEEK_API_KEY not configured");
      }

      const response = await fetch("https://api.deepseek.com/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${DEEPSEEK_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          messages,
          max_tokens: 10000,
        }),
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error("DeepSeek API error:", response.status, errorText);
        answer = "Я не смог корректно обработать этот запрос. Попробуй переформулировать вопрос.";
      } else {
        const data = await response.json();
        answer = data.choices?.[0]?.message?.content || "";
        usage = data.usage;
      }
    } else {
      // OpenAI - check if model requires Responses API
      const requiresResponsesAPI = model.includes("codex");

      if (requiresResponsesAPI) {
        const response = await fetch("https://api.openai.com/v1/responses", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${OPENAI_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model,
            max_output_tokens: 10000,
            reasoning: { effort: "low" },
            input: messages,
          }),
        });

        if (!response.ok) {
          const errorText = await response.text();
          console.error("OpenAI API error:", response.status, errorText);
          answer = "Я не смог корректно обработать этот запрос. Попробуй переформулировать вопрос.";
        } else {
          const data = await response.json();

          if (data.output && Array.isArray(data.output)) {
            const messageOutput = data.output.find((item: any) => item.type === "message");
            if (messageOutput?.content) {
              const firstContent = messageOutput.content[0];
              answer = firstContent?.text || firstContent?.output_text || "";
            }
          }

          if (data.usage) {
            usage = {
              prompt_tokens: data.usage.input_tokens || 0,
              completion_tokens: data.usage.output_tokens || 0,
              total_tokens: data.usage.total_tokens || 0,
            };
          }
        }
      } else {
        const response = await fetch("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${OPENAI_KEY}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model,
            messages,
            max_completion_tokens: 10000,
          }),
        });

        if (!response.ok) {
          const errorText = await response.text();
          console.error("OpenAI API error:", response.status, errorText);
          answer = "Я не смог корректно обработать этот запрос. Попробуй переформулировать вопрос.";
        } else {
          const data = await response.json();
          answer = data.choices?.[0]?.message?.content || "";
          usage = data.usage;
        }
      }
    }

    if (!answer) {
      answer = "Я не смог сформировать ответ на этот вопрос по доступной документации. Попробуй задать его иначе.";
    }

    // Log token usage with workspace_id
    if (usage) {
      await logTokenUsage(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, model, {
        prompt_tokens: usage.prompt_tokens || 0,
        completion_tokens: usage.completion_tokens || 0,
        total_tokens: usage.total_tokens || 0,
      }, workspaceId);
    }

    return new Response(JSON.stringify({ answer }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("Error in documentation-chat:", error);
    return new Response(
      JSON.stringify({
        answer: "Произошла внутренняя ошибка. Попробуй повторить запрос позже.",
        error: error instanceof Error ? error.message : "Unknown error",
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});
