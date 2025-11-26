import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import "https://deno.land/x/xhr@0.1.0/mod.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { messages, originalContext } = await req.json();
    
    if (!messages || !Array.isArray(messages)) {
      return new Response(
        JSON.stringify({ error: 'Messages array is required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const OPENAI_KEY = Deno.env.get('OPENAI_KEY');

    if (!OPENAI_KEY) {
      console.error('Missing OPENAI_KEY environment variable');
      return new Response(
        JSON.stringify({ error: 'Server configuration error' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log('Continuing verification chat with gpt-5-codex...');

    // Build the conversation with original context first
    const conversationMessages = [
      { role: 'system', content: 'You are a helpful code reviewer. You previously reviewed code and now the admin has follow-up questions.' },
      { role: 'assistant', content: `Original context:\n\n${originalContext}` },
      ...messages
    ];

    const openaiResponse = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${OPENAI_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'gpt-5-codex',
        instructions: 'You are a helpful code reviewer assistant. Answer follow-up questions about your previous code review.',
        input: conversationMessages.map(m => `${m.role}: ${m.content}`).join('\n\n'),
        text: { format: { type: 'text' } },
        reasoning: { effort: 'low' },
        max_output_tokens: 2000,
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
    console.log('OpenAI chat response:', JSON.stringify(openaiData));
    
    // Parse response from gpt-5-codex
    let responseText;
    try {
      if (openaiData.output && Array.isArray(openaiData.output)) {
        const messageOutput = openaiData.output.find((item: any) => item.type === 'message');
        if (messageOutput && messageOutput.content && Array.isArray(messageOutput.content)) {
          const textContent = messageOutput.content.find((c: any) => c.type === 'output_text');
          if (textContent && textContent.text) {
            responseText = textContent.text.trim();
          }
        }
      }
      
      if (!responseText) {
        console.error('Failed to extract response. Full output:', JSON.stringify(openaiData.output));
        throw new Error('Invalid response format from OpenAI');
      }
    } catch (parseError) {
      console.error('Error parsing OpenAI response:', parseError);
      return new Response(
        JSON.stringify({ 
          error: 'Failed to parse AI response', 
          details: parseError instanceof Error ? parseError.message : 'Unknown parse error',
        }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    return new Response(
      JSON.stringify({
        response: responseText,
        reasoning: openaiData.output?.find((item: any) => item.type === 'reasoning'),
      }),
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
