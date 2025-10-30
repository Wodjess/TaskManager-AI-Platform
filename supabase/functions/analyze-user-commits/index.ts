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
    const { username, repo, branch, timezoneOffsetMinutes } = await req.json();
    
    if (!username) {
      return new Response(
        JSON.stringify({ error: 'Username is required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (!repo) {
      return new Response(
        JSON.stringify({ error: 'Repository is required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (!branch) {
      return new Response(
        JSON.stringify({ error: 'Branch is required' }),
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

    console.log(`Analyzing commits for user: ${username} in ${repo}/${branch}`);

    // Use client's timezone to compute start of 'today'
    const tzOffset = typeof timezoneOffsetMinutes === 'number' ? timezoneOffsetMinutes : 0; // minutes
    const now = new Date();
    const nowLocal = new Date(now.getTime() - tzOffset * 60_000);
    const startLocal = new Date(nowLocal.getFullYear(), nowLocal.getMonth(), nowLocal.getDate());
    const startOfTodayUTC = new Date(startLocal.getTime() + tzOffset * 60_000);

    // Also fetch a wider window to avoid timezone edge cases
    const sinceDate = new Date(now.getTime() - 36 * 60 * 60 * 1000);
    const sinceISO = sinceDate.toISOString();

    // Fetch commits from repo/branch without author filter (we'll filter manually)
    const commitsResponse = await fetch(
      `https://api.github.com/repos/${repo}/commits?sha=${branch}&since=${sinceISO}&per_page=100`,
      {
        headers: {
          'Authorization': `Bearer ${GITHUB_TOKEN}`,
          'Accept': 'application/vnd.github.v3+json',
          'User-Agent': 'Lovable-Task-Manager',
        },
      }
    );

    if (!commitsResponse.ok) {
      const errorText = await commitsResponse.text();
      console.error('GitHub API error:', commitsResponse.status, errorText);
      
      let errorMessage = `GitHub API error: ${commitsResponse.status}`;
      if (commitsResponse.status === 404) {
        errorMessage = `Репозиторий "${repo}" или ветка "${branch}" не найдены`;
      } else if (commitsResponse.status === 401) {
        errorMessage = 'GitHub токен недействителен';
      } else if (commitsResponse.status === 403) {
        errorMessage = 'Нет прав доступа. Проверьте разрешения GitHub токена.';
      }
      
      return new Response(
        JSON.stringify({ error: errorMessage }),
        { status: commitsResponse.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const allCommits = await commitsResponse.json();

    // Log all commit authors for debugging
    console.log(`Total commits fetched: ${allCommits.length}`);
    allCommits.forEach((commit: any, idx: number) => {
      console.log(
        `Commit ${idx + 1}: author.login="${commit.author?.login}", committer.login="${commit.committer?.login}", commit.author.name="${commit.commit?.author?.name}", commit.committer.name="${commit.commit?.committer?.name}", date="${commit.commit?.author?.date}"`
      );
    });

    // Filter by GitHub username (author or committer) and by 'today' in client's timezone
    const target = username.toLowerCase();
    const startTs = startOfTodayUTC.getTime();

    const extractLoginFromEmail = (email?: string): string | null => {
      if (!email) return null;
      const m1 = email.match(/^\d+\+([\w-]+)@users\.noreply\.github\.com$/i);
      if (m1) return m1[1].toLowerCase();
      const m2 = email.match(/^([\w-]+)@users\.noreply\.github\.com$/i);
      if (m2) return m2[1].toLowerCase();
      return null;
    };

    const commits = allCommits.filter((commit: any) => {
      const authorLogin = commit.author?.login?.toLowerCase();
      const committerLogin = commit.committer?.login?.toLowerCase();
      const authorName = commit.commit?.author?.name?.toLowerCase();
      const committerName = commit.commit?.committer?.name?.toLowerCase();
      const authorEmail = commit.commit?.author?.email;
      const committerEmail = commit.commit?.committer?.email;
      const authorDerived = extractLoginFromEmail(authorEmail);
      const committerDerived = extractLoginFromEmail(committerEmail);

      const matchesUser =
        authorLogin === target ||
        committerLogin === target ||
        authorDerived === target ||
        committerDerived === target ||
        authorName === target ||
        committerName === target;

      const dateStr = commit.commit?.author?.date || commit.commit?.committer?.date;
      const commitDate = dateStr ? new Date(dateStr) : new Date(0);
      const isToday = commitDate.getTime() >= startTs;

      console.log(
        `Checking commit: author="${commit.author?.login}", committer="${commit.committer?.login}", authorEmail="${authorEmail}", committerEmail="${committerEmail}", derived=["${authorDerived}","${committerDerived}"], matches="${matchesUser}", isToday="${isToday}", date="${dateStr}"`
      );

      return matchesUser && isToday;
    });

    console.log(`Found ${commits.length} commits for today from user ${username} (filtered from ${allCommits.length} total commits) `);

    if (commits.length === 0) {
      const note = allCommits.length > 0
        ? `В ветке есть ${allCommits.length} коммит(ов) за последние 36 часов, но не от пользователя ${username} (по данным автора/коммиттера и с учётом часового пояса клиента).`
        : `За последние 36 часов коммитов не обнаружено.`;
      return new Response(
        JSON.stringify({ 
          analysis: `Коммиты пользователя ${username} за сегодня не найдены в репозитории ${repo} (ветка ${branch}). ${note}`
        }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Format commits for analysis
    const commitsText = commits.map((commit: any, index: number) => {
      return `${index + 1}. ${commit.commit.message}\n   SHA: ${commit.sha.substring(0, 7)}\n   Время: ${new Date(commit.commit.author.date).toLocaleString('ru-RU')}`;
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
            content: `Проанализируй коммиты пользователя ${username} за сегодня в репозитории ${repo} (ветка ${branch}) и дай краткую сводку изменений:\n\n${commitsText}`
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
