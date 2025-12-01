import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.56.0";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

interface Commit {
  sha: string;
  message: string;
  repo: string;
  branch: string;
  date: string;
  author_login: string;
  author_name: string;
  diff?: string;
}

interface UserSummary {
  username: string;
  full_name: string;
  commits_count: number;
  repos_touched: string[];
  commits: Commit[];
  summary: string;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { date, force = false } = await req.json();
    const targetDate = date || new Date().toISOString().split('T')[0];
    
    console.log(`Starting daily summary for date: ${targetDate}, force: ${force}`);

    const GITHUB_TOKEN = Deno.env.get('GITHUB_TOKEN');
    const OPENAI_KEY = Deno.env.get('OPENAI_KEY');
    const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!GITHUB_TOKEN || !OPENAI_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      throw new Error('Missing required environment variables');
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    // Check if we have cached data and force is false
    if (!force) {
      const { data: cachedSummary, error: cacheError } = await supabase
        .from('daily_summaries')
        .select('*')
        .eq('date', targetDate)
        .single();

      if (!cacheError && cachedSummary) {
        console.log(`Returning cached data for ${targetDate}`);
        return new Response(
          JSON.stringify({
            ...cachedSummary.summary_data,
            cached: true,
            updated_at: cachedSummary.updated_at,
          }),
          {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          }
        );
      }
    }

    // Get all users from profiles
    const { data: profiles, error: profilesError } = await supabase
      .from('profiles')
      .select('username, full_name');

    if (profilesError) throw profilesError;

    console.log(`Found ${profiles.length} users in profiles`);

    // Fetch all repos for the organization
    const reposResponse = await fetch(
      'https://api.github.com/orgs/The-BM-AI/repos?per_page=100',
      {
        headers: {
          'Authorization': `Bearer ${GITHUB_TOKEN}`,
          'Accept': 'application/vnd.github.v3+json',
          'User-Agent': 'Lovable-Task-Manager',
        },
      }
    );

    if (!reposResponse.ok) {
      const errorText = await reposResponse.text();
      console.error('GitHub API error fetching repos:', reposResponse.status, errorText);
      throw new Error(`Failed to fetch repositories: ${reposResponse.status}`);
    }

    const repos = await reposResponse.json();
    console.log(`Found ${repos.length} repositories`);

    // Collect all commits from all repos and branches
    const allCommits: Commit[] = [];
    const seenCommitShas = new Set<string>();
    const startOfDay = new Date(targetDate);
    startOfDay.setHours(0, 0, 0, 0);
    const since = startOfDay.toISOString();

    for (const repo of repos) {
      console.log(`Processing repo: ${repo.name}`);
      
      // Fetch all branches
      const branchesResponse = await fetch(
        `https://api.github.com/repos/${repo.full_name}/branches?per_page=100`,
        {
          headers: {
            'Authorization': `Bearer ${GITHUB_TOKEN}`,
            'Accept': 'application/vnd.github.v3+json',
            'User-Agent': 'Lovable-Task-Manager',
          },
        }
      );

      if (!branchesResponse.ok) {
        console.error(`Failed to fetch branches for ${repo.name}`);
        continue;
      }

      const branches = await branchesResponse.json();
      console.log(`Found ${branches.length} branches in ${repo.name}`);

      for (const branch of branches) {
        // Fetch commits for this branch since start of day
        const commitsResponse = await fetch(
          `https://api.github.com/repos/${repo.full_name}/commits?sha=${branch.name}&since=${since}&per_page=100`,
          {
            headers: {
              'Authorization': `Bearer ${GITHUB_TOKEN}`,
              'Accept': 'application/vnd.github.v3+json',
              'User-Agent': 'Lovable-Task-Manager',
            },
          }
        );

        if (!commitsResponse.ok) {
          console.error(`Failed to fetch commits for ${repo.name}/${branch.name}`);
          continue;
        }

        const commits = await commitsResponse.json();
        
        for (const commit of commits) {
          // Avoid duplicates (same commit in multiple branches)
          if (seenCommitShas.has(commit.sha)) continue;
          seenCommitShas.add(commit.sha);

          const commitDate = new Date(commit.commit.author.date);
          const commitDateStr = commitDate.toISOString().split('T')[0];
          
          // Only include commits from target date
          if (commitDateStr !== targetDate) continue;

          allCommits.push({
            sha: commit.sha.substring(0, 7),
            message: commit.commit.message,
            repo: repo.name,
            branch: branch.name,
            date: commit.commit.author.date,
            author_login: commit.author?.login || '',
            author_name: commit.commit.author.name,
          });
        }
      }
    }

    console.log(`Collected ${allCommits.length} commits for ${targetDate}`);

    // Load diffs for all commits
    console.log(`Loading diffs for ${allCommits.length} commits...`);
    for (const commit of allCommits) {
      try {
        // Find the repo for this commit
        const repo = repos.find(r => r.name === commit.repo);
        if (!repo) continue;

        const diffResponse = await fetch(
          `https://api.github.com/repos/${repo.full_name}/commits/${commit.sha}`,
          {
            headers: {
              'Authorization': `Bearer ${GITHUB_TOKEN}`,
              'Accept': 'application/vnd.github.diff',
              'User-Agent': 'Lovable-Task-Manager',
            },
          }
        );

        if (diffResponse.ok) {
          const diffText = await diffResponse.text();
          // Limit diff size to avoid token overflow (max 15000 chars per diff)
          commit.diff = diffText.length > 15000 ? diffText.substring(0, 15000) + '\n... (truncated)' : diffText;
        } else {
          console.error(`Failed to fetch diff for commit ${commit.sha}`);
        }
      } catch (error) {
        console.error(`Error loading diff for commit ${commit.sha}:`, error);
      }
    }
    console.log(`Loaded diffs for commits`);

    // Group commits by user
    const userCommitsMap = new Map<string, Commit[]>();
    const unmatchedCommits: Commit[] = [];

    for (const commit of allCommits) {
      let matched = false;

      // Try to match by GitHub login first
      if (commit.author_login) {
        const profile = profiles.find(p => p.username === commit.author_login);
        if (profile) {
          if (!userCommitsMap.has(profile.username)) {
            userCommitsMap.set(profile.username, []);
          }
          userCommitsMap.get(profile.username)!.push(commit);
          matched = true;
          continue;
        }
      }

      // Try to match by author name
      if (!matched && commit.author_name) {
        const profile = profiles.find(p => 
          p.full_name && (
            commit.author_name.toLowerCase().includes(p.full_name.toLowerCase()) ||
            p.full_name.toLowerCase().includes(commit.author_name.toLowerCase())
          )
        );
        if (profile) {
          if (!userCommitsMap.has(profile.username)) {
            userCommitsMap.set(profile.username, []);
          }
          userCommitsMap.get(profile.username)!.push(commit);
          matched = true;
          continue;
        }
      }

      if (!matched) {
        unmatchedCommits.push(commit);
      }
    }

    console.log(`Matched commits for ${userCommitsMap.size} users`);
    console.log(`Unmatched commits: ${unmatchedCommits.length}`);

    // Generate AI summaries for each user
    const userSummaries: UserSummary[] = [];

    for (const [username, commits] of userCommitsMap.entries()) {
      const profile = profiles.find(p => p.username === username);
      const reposTouched = [...new Set(commits.map(c => c.repo))];
      
      console.log(`Generating summary for ${username} (${commits.length} commits)`);

      // Prepare commits text for AI with diffs
      const commitsText = commits.map(c => {
        let text = `[${c.repo}/${c.branch}] ${c.message}`;
        if (c.diff) {
          text += `\n\nИзменения в коде:\n${c.diff}`;
        }
        return text;
      }).join('\n\n---\n\n');

      // Call OpenAI for summarization
      const openaiResponse = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${OPENAI_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          messages: [
            {
              role: 'system',
              content: 'Ты помощник менеджера проектов. Проанализируй список коммитов разработчика за день, включая изменения в коде (diff), и создай краткую суммаризацию (2-4 предложения) на русском языке: что сделал разработчик, над какими функциями/задачами работал, какие изменения внес в код. Будь конкретным и информативным, упоминай технические детали.'
            },
            {
              role: 'user',
              content: `Коммиты разработчика ${profile?.full_name || username} за ${targetDate}:\n\n${commitsText}`
            }
          ],
          max_tokens: 500,
          temperature: 0.7,
        }),
      });

      let summary = 'Не удалось сгенерировать суммаризацию';
      
      if (openaiResponse.ok) {
        const openaiData = await openaiResponse.json();
        summary = openaiData.choices[0]?.message?.content || summary;
      } else {
        console.error(`OpenAI error for ${username}:`, await openaiResponse.text());
      }

      userSummaries.push({
        username,
        full_name: profile?.full_name || username,
        commits_count: commits.length,
        repos_touched: reposTouched,
        commits,
        summary,
      });
    }

    // Sort by commits count descending
    userSummaries.sort((a, b) => b.commits_count - a.commits_count);

    // Find users without commits
    const usersWithoutCommits = profiles
      .filter(p => !userCommitsMap.has(p.username))
      .map(p => p.username);

    console.log(`Generated summaries for ${userSummaries.length} users`);

    // Prepare response data
    const responseData = {
      date: targetDate,
      users: userSummaries,
      users_without_commits: usersWithoutCommits,
      unmatched_commits: unmatchedCommits,
    };

    // Save to database (upsert)
    const { error: upsertError } = await supabase
      .from('daily_summaries')
      .upsert(
        {
          date: targetDate,
          summary_data: responseData,
          updated_at: new Date().toISOString(),
        },
        {
          onConflict: 'date',
        }
      );

    if (upsertError) {
      console.error('Error saving to database:', upsertError);
    } else {
      console.log(`Saved summary for ${targetDate} to database`);
    }

    return new Response(
      JSON.stringify({
        ...responseData,
        cached: false,
        updated_at: new Date().toISOString(),
      }),
      {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    );
  } catch (error) {
    console.error('Error in summarize-daily-work:', error);
    return new Response(
      JSON.stringify({ 
        error: error instanceof Error ? error.message : 'Unknown error',
        details: error instanceof Error ? error.stack : undefined
      }),
      {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    );
  }
});
