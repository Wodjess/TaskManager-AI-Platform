import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { getWorkspaceContextFromToken, fetchCommits } from "../_shared/workspace-utils.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { repo, branch, author } = await req.json();
    
    if (!repo) {
      return new Response(
        JSON.stringify({ error: 'Repository is required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
    const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
    
    // Try to get workspace context from token
    const authHeader = req.headers.get('Authorization') ?? '';
    const token = authHeader.replace('Bearer ', '');
    
    let workspaceContext = null;
    if (token && token !== SUPABASE_ANON_KEY) {
      workspaceContext = await getWorkspaceContextFromToken(SUPABASE_URL, SUPABASE_ANON_KEY, token);
    }

    // Get GitHub token from workspace secrets or global env
    let GITHUB_TOKEN = Deno.env.get('GITHUB_TOKEN');
    
    if (workspaceContext?.secrets?.GITHUB_TOKEN) {
      GITHUB_TOKEN = workspaceContext.secrets.GITHUB_TOKEN;
    }

    // If we have a git provider from workspace context, use it
    if (workspaceContext?.gitProvider) {
      console.log(`Fetching commits for repo: ${repo}, branch: ${branch || 'default'} using workspace ${workspaceContext.gitProvider.type}`);
      
      try {
        const commits = await fetchCommits(workspaceContext.gitProvider, repo, branch || 'main', { author });
        console.log(`Found ${commits.length} commits`);
        
        return new Response(
          JSON.stringify({ commits }),
          { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      } catch (error) {
        console.error('Error fetching commits via workspace-utils:', error);
        return new Response(
          JSON.stringify({ error: error instanceof Error ? error.message : 'Failed to fetch commits' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    }

    // Fallback to direct GitHub API call
    if (!GITHUB_TOKEN) {
      console.error('GITHUB_TOKEN is not set');
      return new Response(
        JSON.stringify({ error: 'GitHub token not configured' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log(`Fetching commits for repo: ${repo}, branch: ${branch || 'default'} using direct GitHub API`);

    // Build URL with query params
    let url = `https://api.github.com/repos/${repo}/commits?per_page=100`;
    if (branch) {
      url += `&sha=${branch}`;
    }
    if (author) {
      url += `&author=${author}`;
    }

    const response = await fetch(url, {
      headers: {
        'Authorization': `Bearer ${GITHUB_TOKEN}`,
        'Accept': 'application/vnd.github.v3+json',
        'User-Agent': 'Lovable-Task-Manager',
      },
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('GitHub API error:', response.status, errorText);
      
      let errorMessage = `GitHub API error: ${response.status}`;
      if (response.status === 404) {
        errorMessage = `Репозиторий "${repo}" не найден. Проверьте название репозитория и права доступа токена.`;
      } else if (response.status === 401) {
        errorMessage = 'GitHub токен недействителен или отсутствует';
      } else if (response.status === 403) {
        errorMessage = 'Нет прав доступа к репозиторию. Проверьте разрешения GitHub токена.';
      }
      
      return new Response(
        JSON.stringify({ error: errorMessage }),
        { status: response.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const commitsData = await response.json();
    
    // Format commits for display
    const commits = commitsData.map((commit: any) => ({
      sha: commit.sha,
      message: commit.commit.message,
      author: commit.commit.author?.name || commit.author?.login || 'Unknown',
      authorEmail: commit.commit.author?.email || '',
      date: commit.commit.author?.date || '',
    }));

    console.log(`Found ${commits.length} commits`);

    return new Response(
      JSON.stringify({ commits }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Error in get-github-commits:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
