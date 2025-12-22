export interface ModelSettings {
  model_name: string;
  api_provider: string;
  api_endpoint?: string;
}

export interface TokenUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface AIResponse<T> {
  data: T;
  usage?: TokenUsage;
}

export async function fetchModelSettings<T extends ModelSettings>(
  supabaseUrl: string,
  supabaseKey: string,
  actionKey: string,
  selectFields: string,
  workspaceId?: string,
): Promise<T | null> {
  try {
    if (workspaceId) {
      const wsResponse = await fetch(
        `${supabaseUrl}/rest/v1/ai_model_settings?action_key=eq.${actionKey}&workspace_id=eq.${workspaceId}&select=${selectFields}`,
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

    const response = await fetch(
      `${supabaseUrl}/rest/v1/ai_model_settings?action_key=eq.${actionKey}&workspace_id=is.null&select=${selectFields}`,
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

export async function logTokenUsage(
  supabaseUrl: string,
  supabaseKey: string,
  actionKey: string,
  modelName: string,
  usage: TokenUsage,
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
        action_key: actionKey,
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

export async function requestJsonObject<T>({
  provider,
  model,
  prompt,
  openaiKey,
  deepseekKey,
  maxTokens = 8000,
}: {
  provider: string;
  model: string;
  prompt: string;
  openaiKey: string;
  deepseekKey?: string;
  maxTokens?: number;
}): Promise<AIResponse<T>> {
  if (provider === "deepseek") {
    if (!deepseekKey) {
      throw new Error("DEEPSEEK_API_KEY is not configured");
    }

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
        model,
        messages,
        temperature: 0,
        max_tokens: maxTokens,
        response_format: { type: "json_object" },
      }),
    });

    if (!deepseekResponse.ok) {
      const errorText = await deepseekResponse.text();
      console.error("DeepSeek API error:", errorText);
      throw new Error(`DeepSeek API error: ${deepseekResponse.statusText}`);
    }

    const deepseekData = await deepseekResponse.json();
    const responseText = deepseekData.choices?.[0]?.message?.content?.trim() || "";

    try {
      return {
        data: JSON.parse(responseText) as T,
        usage: deepseekData.usage
          ? {
              prompt_tokens: deepseekData.usage.prompt_tokens || 0,
              completion_tokens: deepseekData.usage.completion_tokens || 0,
              total_tokens: deepseekData.usage.total_tokens || 0,
            }
          : undefined,
      };
    } catch (parseError) {
      console.error("Failed to parse DeepSeek response:", responseText);
      throw new Error("DeepSeek response is not valid JSON");
    }
  }

  if (model === "gpt-5.1-codex-max") {
    const aiResponse = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${openaiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-5.1-codex-max",
        max_output_tokens: maxTokens,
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
      console.error("OpenAI API error:", errorText);
      throw new Error(`OpenAI API error: ${aiResponse.statusText}`);
    }

    const aiData = await aiResponse.json();
    if (aiData.status === "incomplete") {
      console.error("Response incomplete:", {
        reason: aiData.incomplete_details?.reason,
      });
      throw new Error(`AI response incomplete: ${aiData.incomplete_details?.reason || "unknown reason"}`);
    }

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
      return {
        data: JSON.parse(aiMessage) as T,
        usage: aiData.usage
          ? {
              prompt_tokens: aiData.usage.input_tokens || 0,
              completion_tokens: aiData.usage.output_tokens || 0,
              total_tokens: aiData.usage.total_tokens || 0,
            }
          : undefined,
      };
    } catch (parseError) {
      console.error("Failed to parse AI response:", aiMessage);
      throw new Error("AI response is not valid JSON");
    }
  }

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
      model,
      messages,
      max_completion_tokens: maxTokens,
      response_format: { type: "json_object" },
    }),
  });

  if (!aiResponse.ok) {
    const errorText = await aiResponse.text();
    console.error("OpenAI API error:", errorText);
    throw new Error(`OpenAI API error: ${aiResponse.statusText}`);
  }

  const aiData = await aiResponse.json();
  const responseText = aiData.choices?.[0]?.message?.content?.trim() || "";

  try {
    return {
      data: JSON.parse(responseText) as T,
      usage: aiData.usage
        ? {
            prompt_tokens: aiData.usage.prompt_tokens || 0,
            completion_tokens: aiData.usage.completion_tokens || 0,
            total_tokens: aiData.usage.total_tokens || 0,
          }
        : undefined,
    };
  } catch (parseError) {
    console.error("Failed to parse AI response:", responseText);
    throw new Error("AI response is not valid JSON");
  }
}

export async function requestText({
  provider,
  model,
  messages,
  openaiKey,
  deepseekKey,
  maxTokens = 500,
}: {
  provider: string;
  model: string;
  messages: { role: string; content: string }[];
  openaiKey: string;
  deepseekKey?: string;
  maxTokens?: number;
}): Promise<AIResponse<string>> {
  if (provider === "deepseek") {
    if (!deepseekKey) throw new Error("DEEPSEEK_API_KEY not configured");

    const response = await fetch("https://api.deepseek.com/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deepseekKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: maxTokens,
        temperature: 0,
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error("DeepSeek API error:", response.status, errorText);
      throw new Error(`DeepSeek API error: ${response.status}`);
    }

    const data = await response.json();
    return {
      data: data.choices?.[0]?.message?.content || "",
      usage: data.usage
        ? {
            prompt_tokens: data.usage.prompt_tokens || 0,
            completion_tokens: data.usage.completion_tokens || 0,
            total_tokens: data.usage.total_tokens || 0,
          }
        : undefined,
    };
  }

  const isCodexModel = model.includes("codex");

  if (isCodexModel) {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${openaiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        input: messages,
        max_output_tokens: maxTokens,
        reasoning: { effort: "low" },
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error("OpenAI Responses API error:", response.status, errorText);
      throw new Error(`OpenAI API error: ${response.status}`);
    }

    const data = await response.json();
    const messageOutput = data.output?.find((o: any) => o.type === "message");
    const content = messageOutput?.content?.[0]?.text || "";

    return {
      data: content,
      usage: data.usage
        ? {
            prompt_tokens: data.usage.input_tokens || 0,
            completion_tokens: data.usage.output_tokens || 0,
            total_tokens: data.usage.total_tokens || 0,
          }
        : undefined,
    };
  }

  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${openaiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages,
      max_completion_tokens: maxTokens,
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    console.error("OpenAI Chat API error:", response.status, errorText);
    throw new Error(`OpenAI API error: ${response.status}`);
  }

  const data = await response.json();
  return {
    data: data.choices?.[0]?.message?.content || "",
    usage: data.usage
      ? {
          prompt_tokens: data.usage.prompt_tokens || 0,
          completion_tokens: data.usage.completion_tokens || 0,
          total_tokens: data.usage.total_tokens || 0,
        }
      : undefined,
  };
}
