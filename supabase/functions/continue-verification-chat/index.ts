import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.56.0";
import { getWorkspaceSecrets, getWorkspaceContextFromToken } from "../_shared/workspace-utils.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const ACTION_KEY = 'continue_verification';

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
  workspaceId?: string,
): Promise<void> {
  try {
    await fetch(`${supabaseUrl}/rest/v1/token_usage_logs`, {
      method: 'POST',
      headers: {
        'apikey': supabaseKey,
        'Authorization': `Bearer ${supabaseKey}`,
        'Content-Type': 'application/json',
        'Prefer': 'return=minimal',
      },
      body: JSON.stringify({
        action_key: ACTION_KEY,
        model_name: modelName,
        prompt_tokens: usage.prompt_tokens,
        completion_tokens: usage.completion_tokens,
        total_tokens: usage.total_tokens,
        workspace_id: workspaceId || null,
      }),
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
    const { messages, originalContext, workspaceId: requestWorkspaceId } = await req.json();
    
    if (!messages || !Array.isArray(messages)) {
      return new Response(
        JSON.stringify({ error: 'Messages array is required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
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
    
    // Get model settings from database (workspace-specific or global fallback)
    const settings = await getModelSettings(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, workspaceId);
    const modelName = settings?.model_name || 'gpt-5-mini';
    const apiProvider = settings?.api_provider || 'openai';
    
    console.log(`Using model: ${modelName}, provider: ${apiProvider}`);

    // Get the appropriate API key from workspace secrets
    const OPENAI_KEY = secrets.OPENAI_KEY;
    const DEEPSEEK_API_KEY = secrets.DEEPSEEK_API_KEY;

    if (apiProvider === 'openai' && !OPENAI_KEY) {
      console.error('Missing OPENAI_KEY in workspace secrets');
      return new Response(
        JSON.stringify({ error: 'Server configuration error: OpenAI key not configured for this workspace' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (apiProvider === 'deepseek' && !DEEPSEEK_API_KEY) {
      console.error('Missing DEEPSEEK_API_KEY in workspace secrets');
      return new Response(
        JSON.stringify({ error: 'Server configuration error: DeepSeek key not configured for this workspace' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Build the conversation with original context first
    const systemPrompt = 'You are a helpful code reviewer. You previously reviewed code and now the admin has follow-up questions.';
    const conversationMessages = [
      { role: 'system', content: systemPrompt },
      { role: 'assistant', content: `Original context:\n\n${originalContext}` },
      ...messages
    ];

    let responseText = '';
    let tokenUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };

    if (apiProvider === 'deepseek') {
      // DeepSeek API call
      console.log(`Calling DeepSeek API with model: ${modelName}...`);
      
      const deepseekResponse = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${DEEPSEEK_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: modelName,
          messages: conversationMessages,
          temperature: 0,
          max_tokens: 4000,
        }),
      });

      if (!deepseekResponse.ok) {
        const errorText = await deepseekResponse.text();
        console.error('DeepSeek API error:', deepseekResponse.status, errorText);
        return new Response(
          JSON.stringify({ error: 'AI chat continuation failed' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      const deepseekData = await deepseekResponse.json();
      responseText = deepseekData.choices?.[0]?.message?.content?.trim() || '';
      
      if (deepseekData.usage) {
        tokenUsage = {
          prompt_tokens: deepseekData.usage.prompt_tokens || 0,
          completion_tokens: deepseekData.usage.completion_tokens || 0,
          total_tokens: deepseekData.usage.total_tokens || 0,
        };
      }
    } else if (modelName === 'gpt-5.1-codex-max') {
      // OpenAI Responses API for codex model
      console.log('Calling OpenAI Responses API with gpt-5.1-codex-max...');
      
      const openaiResponse = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${OPENAI_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'gpt-5.1-codex-max',
          instructions: systemPrompt,
          input: conversationMessages.slice(1).map(m => `${m.role}: ${m.content}`).join('\n\n'),
          reasoning: { effort: 'low' },
          max_output_tokens: 4000,
        }),
      });

      if (!openaiResponse.ok) {
        const errorText = await openaiResponse.text();
        console.error('OpenAI API error:', openaiResponse.status, errorText);
        return new Response(
          JSON.stringify({ error: 'AI chat continuation failed' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      const openaiData = await openaiResponse.json();
      
      // Parse response from Responses API
      if (openaiData.output && Array.isArray(openaiData.output)) {
        const messageOutput = openaiData.output.find((item: any) => item.type === 'message');
        if (messageOutput && messageOutput.content && Array.isArray(messageOutput.content)) {
          const textContent = messageOutput.content.find((c: any) => c.type === 'output_text' || c.type === 'text');
          if (textContent) {
            responseText = (textContent.text || textContent.output_text || '').trim();
          }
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
      // OpenAI Chat Completions API for gpt-5-mini
      console.log(`Calling OpenAI Chat Completions API with ${modelName}...`);
      
      const openaiResponse = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${OPENAI_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: modelName,
          messages: conversationMessages,
          max_completion_tokens: 4000,
        }),
      });

      if (!openaiResponse.ok) {
        const errorText = await openaiResponse.text();
        console.error('OpenAI API error:', openaiResponse.status, errorText);
        return new Response(
          JSON.stringify({ error: 'AI chat continuation failed' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      const openaiData = await openaiResponse.json();
      responseText = openaiData.choices?.[0]?.message?.content?.trim() || '';
      
      if (openaiData.usage) {
        tokenUsage = {
          prompt_tokens: openaiData.usage.prompt_tokens || 0,
          completion_tokens: openaiData.usage.completion_tokens || 0,
          total_tokens: openaiData.usage.total_tokens || 0,
        };
      }
    }

    if (!responseText) {
      console.error('Failed to extract response from AI');
      return new Response(
        JSON.stringify({ error: 'Failed to get AI response' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Log token usage
    await logTokenUsage(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, modelName, tokenUsage, workspaceId);
    console.log('Token usage:', tokenUsage);

    return new Response(
      JSON.stringify({ response: responseText }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Error in continue-verification-chat:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
