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

    const GITLAB_TOKEN = Deno.env.get('GITLAB_TOKEN');
    const GITLAB_URL = Deno.env.get('GITLAB_URL') || 'https://git.swifttask.ru';
    const OPENAI_KEY = Deno.env.get('OPENAI_KEY');
    const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!GITLAB_TOKEN || !OPENAI_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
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
      .select('username, full_name, gitlab_username');

    if (profilesError) throw profilesError;

    console.log(`Found ${profiles.length} users in profiles`);

    // Fetch all accessible projects from GitLab (min_access_level=10 = Guest, gets all visible projects)
    const reposResponse = await fetch(
      `${GITLAB_URL}/api/v4/projects?min_access_level=10&per_page=100&order_by=last_activity_at`,
      {
        headers: {
          'PRIVATE-TOKEN': GITLAB_TOKEN,
          'Content-Type': 'application/json',
        },
      }
    );

    if (!reposResponse.ok) {
      const errorText = await reposResponse.text();
      console.error('GitLab API error fetching repos:', reposResponse.status, errorText);
      throw new Error(`Failed to fetch repositories: ${reposResponse.status}`);
    }

    const repos = await reposResponse.json();
    console.log(`Found ${repos.length} repositories`);
    
    // Log profiles for debugging
    console.log('=== PROFILES FOR MATCHING ===');
    for (const profile of profiles) {
      console.log(`Profile: username="${profile.username}", full_name="${profile.full_name}", gitlab_username="${profile.gitlab_username}"`);
    }

    // Collect all commits from all repos and branches
    const allCommits: Commit[] = [];
    const seenCommitShas = new Set<string>();
    const startOfDay = new Date(targetDate);
    startOfDay.setHours(0, 0, 0, 0);
    const since = startOfDay.toISOString();

    for (const repo of repos) {
      console.log(`Processing repo: ${repo.name}`);
      
      const encodedRepo = encodeURIComponent(repo.path_with_namespace);
      
      // Fetch all branches
      const branchesResponse = await fetch(
        `${GITLAB_URL}/api/v4/projects/${encodedRepo}/repository/branches?per_page=100`,
        {
          headers: {
            'PRIVATE-TOKEN': GITLAB_TOKEN,
            'Content-Type': 'application/json',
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
          `${GITLAB_URL}/api/v4/projects/${encodedRepo}/repository/commits?ref_name=${encodeURIComponent(branch.name)}&since=${since}&per_page=100`,
          {
            headers: {
              'PRIVATE-TOKEN': GITLAB_TOKEN,
              'Content-Type': 'application/json',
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
          if (seenCommitShas.has(commit.id)) continue;
          seenCommitShas.add(commit.id);

          const commitDate = new Date(commit.authored_date);
          const commitDateStr = commitDate.toISOString().split('T')[0];
          
          // Only include commits from target date
          if (commitDateStr !== targetDate) continue;

          allCommits.push({
            sha: commit.id, // Use full SHA for API requests
            message: commit.message,
            repo: repo.name,
            branch: branch.name,
            date: commit.authored_date,
            author_login: commit.author_name || '',
            author_name: commit.author_name,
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
        const repo = repos.find((r: any) => r.name === commit.repo);
        if (!repo) continue;

        const encodedRepo = encodeURIComponent(repo.path_with_namespace);
        const diffResponse = await fetch(
          `${GITLAB_URL}/api/v4/projects/${encodedRepo}/repository/commits/${commit.sha}/diff`,
          {
            headers: {
              'PRIVATE-TOKEN': GITLAB_TOKEN,
              'Content-Type': 'application/json',
            },
          }
        );

        if (diffResponse.ok) {
          const diffs = await diffResponse.json();
          const diffText = diffs.map((d: any) => d.diff).join('\n');
          // Limit diff size to avoid token overflow (max 30000 chars per diff)
          commit.diff = diffText.length > 30000 ? diffText.substring(0, 30000) + '\n... (truncated)' : diffText;
        } else {
          console.error(`Failed to fetch diff for commit ${commit.sha}`);
        }
      } catch (error) {
        console.error(`Error loading diff for commit ${commit.sha}:`, error);
      }
    }
    console.log(`Loaded diffs for commits`);

    // Group commits by user with improved matching
    const userCommitsMap = new Map<string, Commit[]>();
    const unmatchedCommits: Commit[] = [];

    // Helper function to normalize strings for comparison
    const normalize = (str: string) => str?.toLowerCase().trim() || '';
    
    // Helper function to check if strings match (exact or partial)
    const matchesName = (commitAuthor: string, profileName: string | null) => {
      if (!profileName) return false;
      const a = normalize(commitAuthor);
      const b = normalize(profileName);
      if (!a || !b) return false;
      // Exact match
      if (a === b) return true;
      // One contains the other (for full names vs short names)
      if (a.includes(b) || b.includes(a)) return true;
      // First word match (for "Влад Иванов" vs "Влад")
      const aFirst = a.split(/\s+/)[0];
      const bFirst = b.split(/\s+/)[0];
      if (aFirst === bFirst && aFirst.length >= 3) return true;
      return false;
    };

    console.log('=== COMMIT AUTHOR MATCHING ===');
    
    for (const commit of allCommits) {
      let matched = false;
      const authorName = commit.author_name || '';
      const authorLogin = commit.author_login || '';

      console.log(`Commit author: name="${authorName}", login="${authorLogin}", repo=${commit.repo}`);

      // Try to match by multiple criteria
      const profile = profiles.find(p => {
        // 1. Exact username match
        if (normalize(p.username) === normalize(authorName)) {
          console.log(`  -> Matched by username: ${p.username}`);
          return true;
        }
        // 2. Exact gitlab_username match (format: @Username)
        if (p.gitlab_username) {
          const gitlabUser = p.gitlab_username.startsWith('@') ? p.gitlab_username.slice(1) : p.gitlab_username;
          if (normalize(gitlabUser) === normalize(authorName)) {
            console.log(`  -> Matched by gitlab_username: ${p.gitlab_username}`);
            return true;
          }
        }
        // 3. Full name match (partial allowed)
        if (matchesName(authorName, p.full_name)) {
          console.log(`  -> Matched by full_name: ${p.full_name}`);
          return true;
        }
        // 4. Author login matches username
        if (authorLogin && normalize(p.username) === normalize(authorLogin)) {
          console.log(`  -> Matched by login to username: ${p.username}`);
          return true;
        }
        // 5. Author login matches gitlab_username
        if (authorLogin && p.gitlab_username) {
          const gitlabUser = p.gitlab_username.startsWith('@') ? p.gitlab_username.slice(1) : p.gitlab_username;
          if (normalize(gitlabUser) === normalize(authorLogin)) {
            console.log(`  -> Matched by login to gitlab_username: ${p.gitlab_username}`);
            return true;
          }
        }
        return false;
      });

      if (profile) {
        if (!userCommitsMap.has(profile.username)) {
          userCommitsMap.set(profile.username, []);
        }
        userCommitsMap.get(profile.username)!.push(commit);
        matched = true;
      }

      if (!matched) {
        console.log(`  -> NO MATCH for author: "${authorName}"`);
        unmatchedCommits.push(commit);
      }
    }

    console.log('=== MATCHING RESULTS ===');
    console.log(`Matched commits for ${userCommitsMap.size} users`);
    for (const [username, commits] of userCommitsMap.entries()) {
      console.log(`  ${username}: ${commits.length} commits`);
    }
    console.log(`Unmatched commits: ${unmatchedCommits.length}`);
    if (unmatchedCommits.length > 0) {
      const uniqueAuthors = [...new Set(unmatchedCommits.map(c => c.author_name))];
      console.log(`  Unmatched authors: ${uniqueAuthors.join(', ')}`);
    }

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
