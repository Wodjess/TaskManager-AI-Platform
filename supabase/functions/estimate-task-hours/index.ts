import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const OPENAI_API_KEY = Deno.env.get("OPENAI_KEY");

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { title, description, taskId } = await req.json();

    if (!title) {
      return new Response(
        JSON.stringify({ error: "Title is required" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    console.log("Estimating hours for task:", { title, description });

    // Call OpenAI API with structured output using tool calling
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${OPENAI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "o4-mini-2025-04-16",
        messages: [
          {
            role: "system",
            content: `Ты эксперт по оценке времени выполнения задач. Твоя задача - проанализировать задачу и оценить, сколько часов потребуется специалисту для её выполнения.

Учитывай:
- Сложность задачи
- Необходимые технические навыки
- Возможные подзадачи
- Тестирование и отладку
- Документирование (если требуется)

Возвращай РЕАЛИСТИЧНУЮ оценку в часах. Учти, что специалист работает эффективно, но не спешит.

Примеры:
- "Исправить опечатку в тексте" = 0.5 часа
- "Добавить кнопку с базовой функциональностью" = 2 часа
- "Разработать систему авторизации" = 16 часов
- "Создать полноценный дашборд с графиками" = 24 часа
- "Интеграция с внешним API" = 8 часов`
          },
          {
            role: "user",
            content: `Оцени время выполнения этой задачи:

Название: ${title}
${description ? `Описание: ${description}` : ""}

Верни только число часов (может быть дробным, например 2.5)`
          }
        ],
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
                    description: "Estimated hours to complete the task (can be decimal)"
                  }
                },
                required: ["hours"],
                additionalProperties: false
              }
            }
          }
        ],
        tool_choice: { type: "function", function: { name: "estimate_hours" } }
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error("AI API error:", response.status, errorText);
      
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
    console.log("AI response:", JSON.stringify(data, null, 2));

    // Extract hours from tool call
    const toolCall = data.choices?.[0]?.message?.tool_calls?.[0];
    if (!toolCall || toolCall.function.name !== "estimate_hours") {
      throw new Error("Invalid AI response format");
    }

    const args = JSON.parse(toolCall.function.arguments);
    const estimatedHours = args.hours;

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
