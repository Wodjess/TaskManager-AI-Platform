/**
 * Unified AI Client for OpenAI and DeepSeek APIs
 * Supports only 4 models:
 * - OpenAI: gpt-5.1-codex-max, gpt-5-mini
 * - DeepSeek: deepseek-chat (V3.2 Non-thinking), deepseek-reasoner (V3.2 Thinking)
 */

export interface AIModelSettings {
  action_key: string;
  action_name: string;
  model_name: string;
  api_endpoint: string;
  api_provider: 'openai' | 'deepseek';
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AIRequestOptions {
  messages: ChatMessage[];
  maxTokens?: number;
  jsonMode?: boolean;
  reasoning?: { effort: 'low' | 'medium' | 'high' };
}

export interface AIResponse {
  content: string;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
  model: string;
  provider: string;
}

// DeepSeek API base URL
const DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';

// OpenAI API URLs
const OPENAI_CHAT_URL = 'https://api.openai.com/v1/chat/completions';
const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses';

/**
 * Get model settings from database with optional workspace filtering
 */
export async function getModelSettings(
  supabaseUrl: string,
  supabaseKey: string,
  actionKey: string,
  workspaceId?: string
): Promise<AIModelSettings | null> {
  try {
    // First try to get workspace-specific settings
    if (workspaceId) {
      const response = await fetch(
        `${supabaseUrl}/rest/v1/ai_model_settings?action_key=eq.${encodeURIComponent(actionKey)}&workspace_id=eq.${workspaceId}&select=*`,
        {
          headers: {
            Authorization: `Bearer ${supabaseKey}`,
            apikey: supabaseKey,
            'Content-Type': 'application/json',
          },
        }
      );

      if (response.ok) {
        const data = await response.json();
        if (data[0]) return data[0];
      }
    }

    // Fall back to global settings (workspace_id IS NULL)
    const response = await fetch(
      `${supabaseUrl}/rest/v1/ai_model_settings?action_key=eq.${encodeURIComponent(actionKey)}&workspace_id=is.null&select=*`,
      {
        headers: {
          Authorization: `Bearer ${supabaseKey}`,
          apikey: supabaseKey,
          'Content-Type': 'application/json',
        },
      }
    );

    if (!response.ok) {
      console.error(`Failed to fetch model settings for ${actionKey}`);
      return null;
    }

    const data = await response.json();
    return data[0] || null;
  } catch (error) {
    console.error('Error fetching model settings:', error);
    return null;
  }
}

/**
 * Log token usage to database
 */
export async function logTokenUsage(
  supabaseUrl: string,
  supabaseKey: string,
  actionKey: string,
  modelName: string,
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number },
  workspaceId?: string
): Promise<void> {
  try {
    const body: Record<string, any> = {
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
      method: 'POST',
      headers: {
        Authorization: `Bearer ${supabaseKey}`,
        apikey: supabaseKey,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify(body),
    });
  } catch (error) {
    console.error('Error logging token usage:', error);
  }
}

/**
 * Determine if model requires OpenAI Responses API (codex models)
 */
function requiresResponsesAPI(modelName: string): boolean {
  return modelName.includes('codex');
}

/**
 * Call OpenAI Chat Completions API (for gpt-5-mini)
 * Note: gpt-5-mini uses max_completion_tokens and does NOT support temperature
 */
async function callOpenAIChatCompletions(
  apiKey: string,
  model: string,
  options: AIRequestOptions
): Promise<AIResponse> {
  const body: any = {
    model,
    messages: options.messages,
    max_completion_tokens: options.maxTokens || 4096,
    // Note: temperature is NOT supported for gpt-5-mini
  };

  if (options.jsonMode) {
    body.response_format = { type: 'json_object' };
  }

  console.log(`Calling OpenAI Chat Completions API with model: ${model}`);

  const response = await fetch(OPENAI_CHAT_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorText = await response.text();
    console.error('OpenAI Chat API error:', response.status, errorText);
    throw new Error(`OpenAI API error: ${response.status} - ${errorText}`);
  }

  const data = await response.json();
  
  return {
    content: data.choices?.[0]?.message?.content || '',
    usage: data.usage,
    model,
    provider: 'openai',
  };
}

/**
 * Call OpenAI Responses API (for gpt-5.1-codex-max)
 */
async function callOpenAIResponses(
  apiKey: string,
  model: string,
  options: AIRequestOptions
): Promise<AIResponse> {
  const body: any = {
    model,
    input: options.messages,
    max_output_tokens: options.maxTokens || 10000,
  };

  if (options.reasoning) {
    body.reasoning = options.reasoning;
  }

  if (options.jsonMode) {
    body.text = { format: { type: 'json_object' } };
  }

  console.log(`Calling OpenAI Responses API with model: ${model}`);

  const response = await fetch(OPENAI_RESPONSES_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorText = await response.text();
    console.error('OpenAI Responses API error:', response.status, errorText);
    throw new Error(`OpenAI Responses API error: ${response.status} - ${errorText}`);
  }

  const data = await response.json();
  
  // Extract content from Responses API format
  let content = '';
  if (data.output && Array.isArray(data.output)) {
    const messageOutput = data.output.find((item: any) => item.type === 'message');
    if (messageOutput?.content) {
      const firstContent = messageOutput.content[0];
      content = firstContent?.text || firstContent?.output_text || '';
    }
  }

  return {
    content,
    usage: data.usage ? {
      prompt_tokens: data.usage.input_tokens || 0,
      completion_tokens: data.usage.output_tokens || 0,
      total_tokens: data.usage.total_tokens || 0,
    } : undefined,
    model,
    provider: 'openai',
  };
}

/**
 * Call DeepSeek API
 * Both deepseek-chat and deepseek-reasoner use temperature: 0
 */
async function callDeepSeek(
  apiKey: string,
  model: string,
  options: AIRequestOptions
): Promise<AIResponse> {
  const body: any = {
    model,
    messages: options.messages,
    max_tokens: options.maxTokens || 4096,
    temperature: 0, // Always use temperature 0 for DeepSeek
  };

  if (options.jsonMode) {
    body.response_format = { type: 'json_object' };
  }

  console.log(`Calling DeepSeek API with model: ${model}`);

  const response = await fetch(DEEPSEEK_API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorText = await response.text();
    console.error('DeepSeek API error:', response.status, errorText);
    throw new Error(`DeepSeek API error: ${response.status} - ${errorText}`);
  }

  const data = await response.json();
  
  return {
    content: data.choices?.[0]?.message?.content || '',
    usage: data.usage,
    model,
    provider: 'deepseek',
  };
}

/**
 * Main function to call AI with automatic provider selection
 */
export async function callAI(
  actionKey: string,
  options: AIRequestOptions,
  env: {
    SUPABASE_URL: string;
    SUPABASE_SERVICE_ROLE_KEY: string;
    OPENAI_KEY: string;
    DEEPSEEK_API_KEY?: string;
  },
  fallbackModel?: string,
  fallbackProvider?: 'openai' | 'deepseek',
  workspaceId?: string
): Promise<AIResponse> {
  // Get settings from database with workspace context
  const settings = await getModelSettings(
    env.SUPABASE_URL,
    env.SUPABASE_SERVICE_ROLE_KEY,
    actionKey,
    workspaceId
  );

  const model = settings?.model_name || fallbackModel || 'gpt-5-mini';
  const provider = settings?.api_provider || fallbackProvider || 'openai';

  console.log(`AI Request - Action: ${actionKey}, Provider: ${provider}, Model: ${model}, Workspace: ${workspaceId || 'global'}`);

  // Validate model-provider compatibility
  if (provider === 'deepseek' && model.includes('codex')) {
    throw new Error(`Model ${model} is not supported with DeepSeek provider. Codex models require OpenAI.`);
  }

  let result: AIResponse;

  if (provider === 'deepseek') {
    const apiKey = env.DEEPSEEK_API_KEY;
    if (!apiKey) {
      throw new Error('DEEPSEEK_API_KEY not configured');
    }
    result = await callDeepSeek(apiKey, model, options);
  } else {
    // OpenAI
    const apiKey = env.OPENAI_KEY;
    if (!apiKey) {
      throw new Error('OPENAI_KEY not configured');
    }

    if (requiresResponsesAPI(model)) {
      result = await callOpenAIResponses(apiKey, model, options);
    } else {
      result = await callOpenAIChatCompletions(apiKey, model, options);
    }
  }

  // Log token usage if available with workspace context
  if (result.usage) {
    await logTokenUsage(
      env.SUPABASE_URL,
      env.SUPABASE_SERVICE_ROLE_KEY,
      actionKey,
      model,
      result.usage,
      workspaceId
    );
  }

  return result;
}

/**
 * Available DeepSeek models (V3.2)
 */
export const DEEPSEEK_MODELS = [
  'deepseek-chat',     // DeepSeek-V3.2 Non-thinking Mode
  'deepseek-reasoner', // DeepSeek-V3.2 Thinking Mode
] as const;

/**
 * Available OpenAI models
 */
export const OPENAI_MODELS = [
  'gpt-5.1-codex-max', // Responses API, high reasoning
  'gpt-5-mini',        // Chat Completions API, fast
] as const;
