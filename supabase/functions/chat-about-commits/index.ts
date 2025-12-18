import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { getWorkspaceSecrets, getWorkspaceContextFromToken } from "../_shared/workspace-utils.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.56.0";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const ACTION_KEY = 'commits_chat';

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

interface Commit {
  sha: string;
  message: string;
  date: string;
  author: string;
  repository: string;
  branch: string;
  diff?: string;
}

interface ModelSettings {
  model_name: string;
  api_provider: string;
  api_endpoint: string;
}

async function getModelSettings(supabaseUrl: string, supabaseKey: string, workspaceId?: string): Promise<ModelSettings | null> {
  try {
    // First try workspace-specific settings
    if (workspaceId) {
      const workspaceResponse = await fetch(
        `${supabaseUrl}/rest/v1/ai_model_settings?action_key=eq.${ACTION_KEY}&workspace_id=eq.${workspaceId}&select=model_name,api_provider,api_endpoint`,
        {
          headers: {
            Authorization: `Bearer ${supabaseKey}`,
            apikey: supabaseKey,
            'Content-Type': 'application/json',
          },
        }
      );
      if (workspaceResponse.ok) {
        const workspaceData = await workspaceResponse.json();
        if (workspaceData && workspaceData.length > 0) {
          console.log(`Using workspace-specific model settings for ${ACTION_KEY}`);
          return workspaceData[0];
        }
      }
    }

    // Fallback to global settings
    const response = await fetch(
      `${supabaseUrl}/rest/v1/ai_model_settings?action_key=eq.${ACTION_KEY}&workspace_id=is.null&select=model_name,api_provider,api_endpoint`,
      {
        headers: {
          Authorization: `Bearer ${supabaseKey}`,
          apikey: supabaseKey,
          'Content-Type': 'application/json',
        },
      }
    );
    if (!response.ok) return null;
    const data = await response.json();
    if (data && data.length > 0) {
      console.log(`Using global model settings for ${ACTION_KEY}`);
      return data[0];
    }
    return null;
  } catch {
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

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { username, date, question, commits, chatHistory = [], workspaceId: requestWorkspaceId } = await req.json();

    if (!username || !date || !question || !commits) {
      return new Response(
        JSON.stringify({ error: 'Missing required parameters' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      throw new Error('Supabase credentials not configured');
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
        JSON.stringify({ error: 'Workspace ID is required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Get workspace secrets if not already loaded from context
    if (!secrets) {
      secrets = await getWorkspaceSecrets(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, workspaceId);
    }

    // Get model settings from database with workspace context
    const modelSettings = await getModelSettings(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, workspaceId);

    const provider = modelSettings?.api_provider || 'openai';
    const model = modelSettings?.model_name || 'gpt-5-mini';

    console.log(`Using provider: ${provider}, model: ${model}`);

    // Get API keys from workspace secrets
    const OPENAI_KEY = secrets.OPENAI_KEY;
    const DEEPSEEK_API_KEY = secrets.DEEPSEEK_API_KEY;

    // Validate API key for selected provider
    if (provider === 'deepseek' && !DEEPSEEK_API_KEY) {
      throw new Error('DEEPSEEK_API_KEY not configured for this workspace');
    }
    if (provider === 'openai' && !OPENAI_KEY) {
      throw new Error('OPENAI_KEY not configured for this workspace');
    }

    // Build context with commits and diffs
    const commitsContext = commits.map((commit: Commit) => {
      return `
Commit: ${commit.sha.substring(0, 7)}
Repository: ${commit.repository}
Branch: ${commit.branch}
Date: ${commit.date}
Message: ${commit.message}
${commit.diff ? `\nCode changes:\n${commit.diff}` : ''}
---`;
    }).join('\n\n');

    const systemPrompt = `Ты помощник администратора для анализа работы разработчика.
У тебя есть полный контекст коммитов сотрудника ${username} за ${date}.

Твоя задача:
- Отвечать на вопросы администратора о работе разработчика
- Анализировать код, изменения, паттерны работы
- Выявлять потенциальные проблемы или хорошие практики
- Отвечать кратко, но информативно на русском языке

Контекст коммитов:
${commitsContext}`;

    const messages: ChatMessage[] = [
      { role: 'user' as const, content: systemPrompt },
      ...chatHistory,
      { role: 'user' as const, content: question }
    ];

    console.log('Sending request with', messages.length, 'messages');

    let answer = '';
    let usage: any = null;

    if (provider === 'deepseek') {
      const response = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${DEEPSEEK_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          messages,
          max_tokens: 6000,
        }),
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error('DeepSeek API error:', response.status, errorText);
        throw new Error(`DeepSeek API error: ${response.status}`);
      }

      const data = await response.json();
      answer = data.choices?.[0]?.message?.content || '';
      usage = data.usage;
      
      console.log('DeepSeek response received, tokens:', usage?.total_tokens);
    } else {
      const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${OPENAI_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          messages,
          max_completion_tokens: 6000,
        }),
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error('OpenAI API error:', response.status, errorText);
        throw new Error(`OpenAI API error: ${response.status}`);
      }

      const data = await response.json();
      console.log('OpenAI response data:', JSON.stringify(data, null, 2));
      
      console.log('Token usage:', {
        prompt: data.usage?.prompt_tokens,
        completion: data.usage?.completion_tokens,
        reasoning: data.usage?.completion_tokens_details?.reasoning_tokens,
        finishReason: data.choices?.[0]?.finish_reason
      });
      
      answer = data.choices?.[0]?.message?.content || data.choices?.[0]?.text || '';
      usage = data.usage;
      const finishReason = data.choices?.[0]?.finish_reason;

      if (finishReason === 'length' && (!answer || answer.trim() === '')) {
        console.warn('Response truncated due to token limit, reasoning exhausted all tokens');
        answer = 'Вопрос слишком сложный для текущего лимита. Попробуй разбить его на несколько более простых вопросов.';
      }
    }

    if (!answer || answer.trim() === '') {
      console.warn('AI returned empty content, using fallback message');
      answer = 'Извини, я не смог сформировать содержательный ответ по этим коммитам. Попробуй переформулировать вопрос или уточнить, что именно нужно проанализировать.';
    }

    // Log token usage to database with workspace_id
    if (usage) {
      await logTokenUsage(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, model, {
        prompt_tokens: usage.prompt_tokens || 0,
        completion_tokens: usage.completion_tokens || 0,
        total_tokens: usage.total_tokens || 0,
      }, workspaceId);
    }

    return new Response(
      JSON.stringify({ answer }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error) {
    console.error('Error in chat-about-commits:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
