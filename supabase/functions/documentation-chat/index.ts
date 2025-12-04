import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.56.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { question, chatHistory } = await req.json();

    if (!question || typeof question !== "string") {
      return new Response(JSON.stringify({ error: "Question is required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const OPENAI_KEY = Deno.env.get("OPENAI_KEY");
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!OPENAI_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      console.error("Missing required environment variables");
      return new Response(JSON.stringify({ error: "Server configuration error" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    console.log("Processing question:", question);

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    // Expand query with synonyms using gpt-5-mini
    console.log("Expanding query with synonyms...");
    const expansionResponse = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${OPENAI_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-5-mini-2025-08-07",
        messages: [
          {
            role: "system",
            content:
              "Ты помогаешь улучшить поиск по документации. Перефразируй запрос пользователя 3-5 разными способами, используя синонимы и альтернативные формулировки. Верни только переформулировки, каждую с новой строки, без нумерации и дополнительных комментариев.",
          },
          { role: "user", content: question },
        ],
        max_completion_tokens: 300,
      }),
    });

    let expandedQuery = question;
    if (expansionResponse.ok) {
      const expansionData = await expansionResponse.json();
      const synonyms = expansionData?.choices?.[0]?.message?.content || "";
      expandedQuery = `${question}\n${synonyms}`;
      console.log("Query expanded with synonyms");
    } else {
      console.warn("Failed to expand query, using original");
    }

    // Create embedding for the expanded question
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

    // Perform vector similarity search (semantic)
    console.log("Performing semantic search...");
    console.log("Question embedding length:", questionEmbedding.length);

    // Convert embedding array to string format for the updated function
    const embeddingString = `[${questionEmbedding.join(",")}]`;
    console.log("Embedding string preview:", embeddingString.slice(0, 100) + "...");

    const { data: semanticMatches, error: searchError } = await supabase.rpc("match_documents", {
      query_embedding_text: embeddingString,
      match_threshold: 0, // No threshold - always return top results
      match_count: 10,
    });

    if (searchError) {
      console.error("Semantic search error:", JSON.stringify(searchError));
    }

    console.log(`Semantic search found ${semanticMatches?.length || 0} documents`);
    if (semanticMatches && semanticMatches.length > 0) {
      console.log(
        "Top semantic matches:",
        semanticMatches.slice(0, 3).map((d) => ({
          file: d.file_path,
          similarity: d.similarity,
        })),
      );
    }

    // Extract keywords from question for hybrid search - clean special characters
    const keywords = question
      .toLowerCase()
      .replace(/[^a-zа-яё0-9\s]/gi, " ") // Remove all special characters
      .split(/\s+/)
      .filter((word) => word.length > 3) // Filter out short words
      .filter((word) => !["как", "что", "где", "когда", "почему", "зачем", "какой", "какая", "какие"].includes(word))
      .slice(0, 10); // Limit number of keywords

    console.log("Extracted keywords for search:", keywords);

    // Perform keyword search
    let keywordMatches: any[] = [];
    if (keywords.length > 0) {
      console.log("Performing keyword search...");

      // Build OR query for keywords
      const keywordQuery = keywords.map((kw) => `content.ilike.%${kw}%`).join(",");

      const { data: kwDocs, error: kwError } = await supabase
        .from("documentation_embeddings")
        .select("file_path, content")
        .or(keywordQuery)
        .limit(1);

      if (kwError) {
        console.error("Keyword search error:", kwError);
      } else if (kwDocs) {
        keywordMatches = kwDocs.map((doc) => ({
          ...doc,
          similarity: 0.3, // Base score for keyword matches
          match_type: "keyword",
        }));
        console.log(`Keyword search found ${keywordMatches.length} documents`);
      }
    }

    // Combine semantic and keyword results, remove duplicates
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
      .slice(0, 11); // 10 semantic + 1 keyword max

    console.log(`Final result: ${relevantDocs.length} unique documents (semantic + keyword combined)`);

    // Build context from relevant documents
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

    // Build conversation messages
    const messages = [
      { role: "system", content: systemPrompt },
      ...(chatHistory || []),
      { role: "user", content: question },
    ];

    console.log("Calling OpenAI gpt-5.1-codex via Responses API...");

    const openaiResponse = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${OPENAI_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-5.1-codex-max",
        max_output_tokens: 10000,
        reasoning: { effort: "medium" },
        input: messages,
      }),
    });

    if (!openaiResponse.ok) {
      const errorText = await openaiResponse.text();
      console.error("OpenAI API error:", openaiResponse.status, errorText);

      // Вместо ошибки HTTP всегда возвращаем осмысленный ответ,
      // чтобы на клиенте пользователь видел сообщение, а не "тишину"
      const fallbackAnswer =
        "Я не смог корректно обработать этот запрос к модели ИИ. Попробуй переформулировать вопрос более кратко или уточнить, о какой части системы идёт речь.";

      return new Response(
        JSON.stringify({
          answer: fallbackAnswer,
          error: "AI chat failed",
          details: errorText,
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    const openaiData = await openaiResponse.json();
    console.log("OpenAI response received");

    // Check for incomplete response
    if (openaiData.status === "incomplete") {
      console.warn("Response incomplete:", openaiData.incomplete_reason);
    }

    // Log token usage
    if (openaiData.usage) {
      console.log("Token usage:", {
        input: openaiData.usage.input_tokens,
        output: openaiData.usage.output_tokens,
        total: openaiData.usage.total_tokens,
      });
    }

    // Extract answer from Responses API format
    let answer = "";
    if (openaiData.output && Array.isArray(openaiData.output)) {
      const messageOutput = openaiData.output.find((item: any) => item.type === "message");
      if (messageOutput && messageOutput.content) {
        const firstContent = messageOutput.content[0];
        answer = firstContent?.text || firstContent?.output_text || "";
      }
    }

    if (!answer) {
      console.error("Failed to extract answer from response:", JSON.stringify(openaiData).slice(0, 500));
      answer =
        "Я не смог сформировать ответ на этот вопрос по доступной документации. Попробуй задать его иначе или более узко.";
    }

    return new Response(JSON.stringify({ answer }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("Error in documentation-chat:", error);
    const fallbackAnswer =
      "Произошла внутренняя ошибка при обращении к RAG‑агенту. Попробуй повторить запрос чуть позже или переформулировать вопрос.";

    // Также не роняем запрос, а возвращаем текстовый ответ
    return new Response(
      JSON.stringify({
        answer: fallbackAnswer,
        error: error instanceof Error ? error.message : "Unknown error",
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});

// Helper function to calculate cosine similarity
function cosineSimilarity(a: number[], b: number[]): number {
  let dotProduct = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
}
