import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { username } = await req.json();
    
    if (!username) {
      return new Response(
        JSON.stringify({ error: 'Username is required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const GITHUB_TOKEN = Deno.env.get('GITHUB_TOKEN');
    const OPENAI_KEY = Deno.env.get('OPENAI_KEY');
    
    if (!GITHUB_TOKEN) {
      console.error('GITHUB_TOKEN is not set');
      return new Response(
        JSON.stringify({ error: 'GitHub token not configured' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (!OPENAI_KEY) {
      console.error('OPENAI_KEY is not set');
      return new Response(
        JSON.stringify({ error: 'OpenAI key not configured' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log(`Analyzing commits for user: ${username}`);

    // Get today's date range
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayISO = today.toISOString();

    // Fetch user's repositories from GitHub
    // Note: You need to specify the repo or get all repos the user has access to
    // For this example, we'll fetch from a specific repo that should be configured
    // You may want to make this configurable or fetch from multiple repos
    
    // For now, let's assume we're checking commits across all accessible repos
    // This is a simplified version - in production you'd want to specify repos
    const searchResponse = await fetch(
      `https://api.github.com/search/commits?q=author:${username}+author-date:>=${todayISO}&sort=author-date&order=desc&per_page=100`,
      {
        headers: {
          'Authorization': `Bearer ${GITHUB_TOKEN}`,
          'Accept': 'application/vnd.github.cloak-preview+json',
          'User-Agent': 'Lovable-Task-Manager',
        },
      }
    );

    if (!searchResponse.ok) {
      const errorText = await searchResponse.text();
      console.error('GitHub API error:', searchResponse.status, errorText);
      
      let errorMessage = `GitHub API error: ${searchResponse.status}`;
      if (searchResponse.status === 404) {
        errorMessage = `Пользователь "${username}" не найден на GitHub`;
      } else if (searchResponse.status === 401) {
        errorMessage = 'GitHub токен недействителен';
      } else if (searchResponse.status === 403) {
        errorMessage = 'Нет прав доступа. Проверьте разрешения GitHub токена.';
      }
      
      return new Response(
        JSON.stringify({ error: errorMessage }),
        { status: searchResponse.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const searchData = await searchResponse.json();
    const commits = searchData.items || [];

    console.log(`Found ${commits.length} commits for today`);

    if (commits.length === 0) {
      return new Response(
        JSON.stringify({ 
          analysis: `У пользователя ${username} не было коммитов за сегодня.`
        }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Format commits for analysis
    const commitsText = commits.map((commit: any, index: number) => {
      return `${index + 1}. ${commit.commit.message}\n   Репозиторий: ${commit.repository.full_name}\n   Время: ${new Date(commit.commit.author.date).toLocaleString('ru-RU')}`;
    }).join('\n\n');

    // Analyze commits with GPT-5
    const openaiResponse = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${OPENAI_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'gpt-5-2025-08-07',
        messages: [
          {
            role: 'system',
            content: 'Ты - помощник для анализа коммитов разработчика. Твоя задача - проанализировать список коммитов за день и дать краткую сводку основных изменений. Отвечай на русском языке. Будь кратким и структурированным.'
          },
          {
            role: 'user',
            content: `Проанализируй коммиты пользователя ${username} за сегодня и дай краткую сводку изменений:\n\n${commitsText}`
          }
        ],
        max_completion_tokens: 1000,
      }),
    });

    if (!openaiResponse.ok) {
      const errorText = await openaiResponse.text();
      console.error('OpenAI API error:', openaiResponse.status, errorText);
      return new Response(
        JSON.stringify({ error: 'Ошибка при анализе с помощью GPT-5' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const openaiData = await openaiResponse.json();
    const analysis = openaiData.choices[0].message.content;

    return new Response(
      JSON.stringify({ analysis }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Error in analyze-user-commits:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
