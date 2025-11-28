import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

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

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { username, date, question, commits, chatHistory = [] } = await req.json();

    if (!username || !date || !question || !commits) {
      return new Response(
        JSON.stringify({ error: 'Missing required parameters' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const OPENAI_KEY = Deno.env.get('OPENAI_KEY');
    if (!OPENAI_KEY) {
      throw new Error('OPENAI_KEY not configured');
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

    console.log('Sending request to OpenAI with', messages.length, 'messages');

    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${OPENAI_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'gpt-5-mini',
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
    
    // Логируем usage для мониторинга
    console.log('Token usage:', {
      prompt: data.usage?.prompt_tokens,
      completion: data.usage?.completion_tokens,
      reasoning: data.usage?.completion_tokens_details?.reasoning_tokens,
      finishReason: data.choices?.[0]?.finish_reason
    });
    
    let answer = data.choices?.[0]?.message?.content || data.choices?.[0]?.text || '';
    const finishReason = data.choices?.[0]?.finish_reason;

    // Обработка finish_reason: "length"
    if (finishReason === 'length' && (!answer || answer.trim() === '')) {
      console.warn('Response truncated due to token limit, reasoning exhausted all tokens');
      answer = 'Вопрос слишком сложный для текущего лимита. Попробуй разбить его на несколько более простых вопросов.';
    } else if (!answer || answer.trim() === '') {
      console.warn('OpenAI returned empty content, using fallback message');
      answer = 'Извини, я не смог сформировать содержательный ответ по этим коммитам. Попробуй переформулировать вопрос или уточнить, что именно нужно проанализировать.';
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
