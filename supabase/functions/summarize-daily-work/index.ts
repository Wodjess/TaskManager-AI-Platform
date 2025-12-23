import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.56.0";
import { getWorkspaceSecrets, determineGitProvider } from "../_shared/workspace-utils.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const ACTION_KEY = 'daily_summary';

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

interface ModelSettings {
  model_name: string;
  api_provider: string;
}

async function getModelSettings(supabaseUrl: string, supabaseKey: string, workspaceId?: string): Promise<ModelSettings | null> {
  try {
    // First try to find workspace-specific settings
    if (workspaceId) {
      const wsResponse = await fetch(
        `${supabaseUrl}/rest/v1/ai_model_settings?action_key=eq.${ACTION_KEY}&workspace_id=eq.${workspaceId}&select=model_name,api_provider`,
        {
          headers: {
            Authorization: `Bearer ${supabaseKey}`,
            apikey: supabaseKey,
            'Content-Type': 'application/json',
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
      `${supabaseUrl}/rest/v1/ai_model_settings?action_key=eq.${ACTION_KEY}&workspace_id=is.null&select=model_name,api_provider`,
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
    return data[0] || null;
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
    await fetch(`${supabaseUrl}/rest/v1/token_usage_logs`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${supabaseKey}`,
        apikey: supabaseKey,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify({
        action_key: ACTION_KEY,
        model_name: modelName,
        prompt_tokens: usage.prompt_tokens,
        completion_tokens: usage.completion_tokens,
        total_tokens: usage.total_tokens,
        workspace_id: workspaceId,
      }),
    });
  } catch (error) {
    console.error('Error logging token usage:', error);
  }
}

async function callAI(
  messages: { role: string; content: string }[],
  provider: string,
  model: string,
  openaiKey: string,
  deepseekKey: string | undefined,
  maxTokens: number = 500
): Promise<{ content: string; usage?: any }> {
  console.log(`Calling AI - Provider: ${provider}, Model: ${model}`);

  if (provider === 'deepseek') {
    if (!deepseekKey) throw new Error('DEEPSEEK_API_KEY not configured');
    
    const response = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${deepseekKey}`,
        'Content-Type': 'application/json',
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
      console.error('DeepSeek API error:', response.status, errorText);
      throw new Error(`DeepSeek API error: ${response.status}`);
    }

    const data = await response.json();
    return {
      content: data.choices?.[0]?.message?.content || '',
      usage: data.usage,
    };
  } else {
    const isCodexModel = model.includes('codex');
    
    if (isCodexModel) {
      const response = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${openaiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          input: messages,
          max_output_tokens: maxTokens,
          reasoning: { effort: 'low' },
        }),
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error('OpenAI Responses API error:', response.status, errorText);
        throw new Error(`OpenAI API error: ${response.status}`);
      }

      const data = await response.json();
      const messageOutput = data.output?.find((o: any) => o.type === 'message');
      const content = messageOutput?.content?.[0]?.text || '';
      
      return {
        content,
        usage: data.usage ? {
          prompt_tokens: data.usage.input_tokens || 0,
          completion_tokens: data.usage.output_tokens || 0,
          total_tokens: data.usage.total_tokens || 0,
        } : undefined,
      };
    } else {
      const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${openaiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          messages,
          max_completion_tokens: maxTokens,
        }),
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error('OpenAI Chat API error:', response.status, errorText);
        throw new Error(`OpenAI API error: ${response.status}`);
      }

      const data = await response.json();
      return {
        content: data.choices?.[0]?.message?.content || '',
        usage: data.usage,
      };
    }
  }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Check authentication - x-cron-secret for cron calls, JWT for manual calls
    const cronSecret = req.headers.get('x-cron-secret');
    const expectedSecret = Deno.env.get('CRON_SECRET');
    const authHeader = req.headers.get('authorization');

    const isCronAuth = expectedSecret && cronSecret === expectedSecret;
    const isJwtAuth = authHeader?.startsWith('Bearer ');

    if (!isCronAuth && !isJwtAuth) {
      console.error('Unauthorized: No valid authentication provided');
      return new Response(
        JSON.stringify({ error: 'Unauthorized' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { date, force = false, workspaceId } = await req.json();
    const targetDate = date || new Date().toISOString().split('T')[0];
    
    console.log(`Starting daily summary for date: ${targetDate}, force: ${force}`);

    const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      throw new Error('Missing required environment variables: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY');
    }

    if (!workspaceId) {
      throw new Error('workspaceId is required');
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    // Get workspace secrets
    const secrets = await getWorkspaceSecrets(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, workspaceId);
    const gitProvider = determineGitProvider(secrets);

    if (!gitProvider) {
      throw new Error('No Git provider configured for this workspace');
    }

    // Get API keys from workspace secrets
    const OPENAI_KEY = secrets.OPENAI_KEY || '';
    const DEEPSEEK_API_KEY = secrets.DEEPSEEK_API_KEY;

    // Get model settings (workspace-specific or global fallback)
    const modelSettings = await getModelSettings(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, workspaceId);
    const provider = modelSettings?.api_provider || 'openai';
    const model = modelSettings?.model_name || 'gpt-5-mini';
    
    // Validate that the correct API key is available for the selected provider
    if (provider === 'openai' && !OPENAI_KEY) {
      throw new Error('OPENAI_KEY not configured for this workspace but OpenAI provider selected');
    }
    if (provider === 'deepseek' && !DEEPSEEK_API_KEY) {
      throw new Error('DEEPSEEK_API_KEY not configured for this workspace but DeepSeek provider selected');
    }
    
    console.log(`Using LLM provider: ${provider}, model: ${model}, git: ${gitProvider.type}`);

    // Check if we have cached data and force is false
    if (!force) {
      const { data: cachedSummary, error: cacheError } = await supabase
        .from('daily_summaries')
        .select('*')
        .eq('date', targetDate)
        .eq('workspace_id', workspaceId)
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

    // Get all users from profiles that are workspace members
    const { data: workspaceMembers, error: membersError } = await supabase
      .from('workspace_members')
      .select('user_id')
      .eq('workspace_id', workspaceId);

    if (membersError) throw membersError;

    const memberUserIds = workspaceMembers?.map(m => m.user_id) || [];
    
    if (memberUserIds.length === 0) {
      return new Response(
        JSON.stringify({
          date: targetDate,
          users: [],
          users_without_commits: [],
          unmatched_commits: [],
          cached: false,
          updated_at: new Date().toISOString(),
        }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const { data: profiles, error: profilesError } = await supabase
      .from('profiles')
      .select('username, full_name, gitlab_username')
      .in('user_id', memberUserIds);

    if (profilesError) throw profilesError;

    console.log(`Found ${profiles.length} users in profiles`);

    // Collect all commits from all repos and branches
    const allCommits: Commit[] = [];
    const seenCommitShas = new Set<string>();
    const startOfDay = new Date(targetDate);
    startOfDay.setHours(0, 0, 0, 0);
    const since = startOfDay.toISOString();

    if (gitProvider.type === 'gitlab') {
      // Fetch all accessible projects from GitLab
      const reposResponse = await fetch(
        `${gitProvider.baseUrl}/api/v4/projects?min_access_level=10&per_page=100&order_by=last_activity_at`,
        {
          headers: {
            'PRIVATE-TOKEN': gitProvider.token,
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

      for (const repo of repos) {
        const encodedRepo = encodeURIComponent(repo.path_with_namespace);
        
        const branchesResponse = await fetch(
          `${gitProvider.baseUrl}/api/v4/projects/${encodedRepo}/repository/branches?per_page=100`,
          {
            headers: {
              'PRIVATE-TOKEN': gitProvider.token,
              'Content-Type': 'application/json',
            },
          }
        );

        if (!branchesResponse.ok) continue;

        const branches = await branchesResponse.json();

        for (const branch of branches) {
          const commitsResponse = await fetch(
            `${gitProvider.baseUrl}/api/v4/projects/${encodedRepo}/repository/commits?ref_name=${encodeURIComponent(branch.name)}&since=${since}&per_page=100`,
            {
              headers: {
                'PRIVATE-TOKEN': gitProvider.token,
                'Content-Type': 'application/json',
              },
            }
          );

          if (!commitsResponse.ok) continue;

          const commits = await commitsResponse.json();
          
          for (const commit of commits) {
            if (seenCommitShas.has(commit.id)) continue;
            seenCommitShas.add(commit.id);

            const commitDate = new Date(commit.authored_date);
            const commitDateStr = commitDate.toISOString().split('T')[0];
            
            if (commitDateStr !== targetDate) continue;

            allCommits.push({
              sha: commit.id,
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

      // Load diffs for all commits
      for (const commit of allCommits) {
        try {
          const repo = repos.find((r: any) => r.name === commit.repo);
          if (!repo) continue;

          const encodedRepo = encodeURIComponent(repo.path_with_namespace);
          const diffResponse = await fetch(
            `${gitProvider.baseUrl}/api/v4/projects/${encodedRepo}/repository/commits/${commit.sha}/diff`,
            {
              headers: {
                'PRIVATE-TOKEN': gitProvider.token,
                'Content-Type': 'application/json',
              },
            }
          );

          if (diffResponse.ok) {
            const diffs = await diffResponse.json();
            const diffText = diffs.map((d: any) => d.diff).join('\n');
            commit.diff = diffText.length > 30000 ? diffText.substring(0, 30000) + '\n... (truncated)' : diffText;
          }
        } catch (error) {
          console.error(`Error loading diff for commit ${commit.sha}:`, error);
        }
      }
    } else {
      // GitHub
      const reposResponse = await fetch(
        `https://api.github.com/user/repos?per_page=100&sort=updated`,
        {
          headers: {
            Authorization: `Bearer ${gitProvider.token}`,
            Accept: 'application/vnd.github.v3+json',
          },
        }
      );

      if (!reposResponse.ok) {
        throw new Error(`Failed to fetch repositories from GitHub: ${reposResponse.status}`);
      }

      const repos = await reposResponse.json();
      console.log(`Found ${repos.length} repositories from GitHub`);

      for (const repo of repos) {
        const branchesResponse = await fetch(
          `https://api.github.com/repos/${repo.full_name}/branches?per_page=100`,
          {
            headers: {
              Authorization: `Bearer ${gitProvider.token}`,
              Accept: 'application/vnd.github.v3+json',
            },
          }
        );

        if (!branchesResponse.ok) continue;

        const branches = await branchesResponse.json();

        for (const branch of branches) {
          const commitsResponse = await fetch(
            `https://api.github.com/repos/${repo.full_name}/commits?sha=${encodeURIComponent(branch.name)}&since=${since}&per_page=100`,
            {
              headers: {
                Authorization: `Bearer ${gitProvider.token}`,
                Accept: 'application/vnd.github.v3+json',
              },
            }
          );

          if (!commitsResponse.ok) continue;

          const commits = await commitsResponse.json();
          
          for (const commit of commits) {
            if (seenCommitShas.has(commit.sha)) continue;
            seenCommitShas.add(commit.sha);

            const commitDate = new Date(commit.commit.author.date);
            const commitDateStr = commitDate.toISOString().split('T')[0];
            
            if (commitDateStr !== targetDate) continue;

            allCommits.push({
              sha: commit.sha,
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

      // Load diffs for all commits
      for (const commit of allCommits) {
        try {
          const repo = repos.find((r: any) => r.name === commit.repo);
          if (!repo) continue;

          const commitResponse = await fetch(
            `https://api.github.com/repos/${repo.full_name}/commits/${commit.sha}`,
            {
              headers: {
                Authorization: `Bearer ${gitProvider.token}`,
                Accept: 'application/vnd.github.v3+json',
              },
            }
          );

          if (commitResponse.ok) {
            const commitData = await commitResponse.json();
            const diffText = (commitData.files || []).map((f: any) => f.patch || '').join('\n');
            commit.diff = diffText.length > 30000 ? diffText.substring(0, 30000) + '\n... (truncated)' : diffText;
          }
        } catch (error) {
          console.error(`Error loading diff for commit ${commit.sha}:`, error);
        }
      }
    }

    console.log(`Collected ${allCommits.length} commits for ${targetDate}`);

    // Group commits by user
    const userCommitsMap = new Map<string, Commit[]>();
    const unmatchedCommits: Commit[] = [];
    const normalize = (str: string) => str?.toLowerCase().trim() || '';
    
    const matchesName = (commitAuthor: string, profileName: string | null) => {
      if (!profileName) return false;
      const a = normalize(commitAuthor);
      const b = normalize(profileName);
      if (!a || !b) return false;
      if (a === b) return true;
      if (a.includes(b) || b.includes(a)) return true;
      const aFirst = a.split(/\s+/)[0];
      const bFirst = b.split(/\s+/)[0];
      if (aFirst === bFirst && aFirst.length >= 3) return true;
      return false;
    };

    for (const commit of allCommits) {
      const authorName = commit.author_name || '';
      const authorLogin = commit.author_login || '';

      const profile = profiles.find(p => {
        if (normalize(p.username) === normalize(authorName)) return true;
        if (p.gitlab_username) {
          const gitlabUser = p.gitlab_username.startsWith('@') ? p.gitlab_username.slice(1) : p.gitlab_username;
          if (normalize(gitlabUser) === normalize(authorName)) return true;
        }
        if (matchesName(authorName, p.full_name)) return true;
        if (authorLogin && normalize(p.username) === normalize(authorLogin)) return true;
        if (authorLogin && p.gitlab_username) {
          const gitlabUser = p.gitlab_username.startsWith('@') ? p.gitlab_username.slice(1) : p.gitlab_username;
          if (normalize(gitlabUser) === normalize(authorLogin)) return true;
        }
        return false;
      });

      if (profile) {
        if (!userCommitsMap.has(profile.username)) {
          userCommitsMap.set(profile.username, []);
        }
        userCommitsMap.get(profile.username)!.push(commit);
      } else {
        unmatchedCommits.push(commit);
      }
    }

    console.log(`Matched commits for ${userCommitsMap.size} users`);

    // Generate AI summaries for each user
    const userSummaries: UserSummary[] = [];

    for (const [username, commits] of userCommitsMap.entries()) {
      const profile = profiles.find(p => p.username === username);
      const reposTouched = [...new Set(commits.map(c => c.repo))];
      
      console.log(`Generating summary for ${username} (${commits.length} commits)`);

      const commitsText = commits.map(c => {
        let text = `[${c.repo}/${c.branch}] ${c.message}`;
        if (c.diff) {
          text += `\n\nИзменения в коде:\n${c.diff}`;
        }
        return text;
      }).join('\n\n---\n\n');

      let summary = 'Не удалось сгенерировать суммаризацию';

      try {
        const result = await callAI(
          [
            {
              role: 'system',
              content: 'Ты помощник менеджера проектов. Проанализируй список коммитов разработчика за день, включая изменения в коде (diff), и создай краткую суммаризацию (2-4 предложения) на русском языке: что сделал разработчик, над какими функциями/задачами работал, какие изменения внес в код. Будь конкретным и информативным, упоминай технические детали.'
            },
            {
              role: 'user',
              content: `Коммиты разработчика ${profile?.full_name || username} за ${targetDate}:\n\n${commitsText}`
            }
          ],
          provider,
          model,
          OPENAI_KEY,
          DEEPSEEK_API_KEY,
          500
        );

        summary = result.content || summary;

        if (result.usage) {
          await logTokenUsage(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, model, {
            prompt_tokens: result.usage.prompt_tokens || 0,
            completion_tokens: result.usage.completion_tokens || 0,
            total_tokens: result.usage.total_tokens || 0,
          }, workspaceId);
        }
      } catch (error) {
        console.error(`AI error for ${username}:`, error);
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

    userSummaries.sort((a, b) => b.commits_count - a.commits_count);

    const usersWithoutCommits = profiles
      .filter(p => !userCommitsMap.has(p.username))
      .map(p => p.username);

    const responseData = {
      date: targetDate,
      users: userSummaries,
      users_without_commits: usersWithoutCommits,
      unmatched_commits: unmatchedCommits,
    };

    // Save to database
    await supabase
      .from('daily_summaries')
      .upsert(
        {
          date: targetDate,
          workspace_id: workspaceId,
          summary_data: responseData,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'date,workspace_id' }
      );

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
