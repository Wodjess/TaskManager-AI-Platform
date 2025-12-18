import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { getWorkspaceContextFromToken, fetchBranches } from "../_shared/workspace-utils.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { repo } = await req.json();
    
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
      console.log(`Fetching branches for repo: ${repo} using workspace ${workspaceContext.gitProvider.type}`);
      
      try {
        const branches = await fetchBranches(workspaceContext.gitProvider, repo);
        console.log(`Found ${branches.length} branches`);
        
        return new Response(
          JSON.stringify({ branches }),
          { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      } catch (error) {
        console.error('Error fetching branches via workspace-utils:', error);
        return new Response(
          JSON.stringify({ error: error instanceof Error ? error.message : 'Failed to fetch branches' }),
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

    console.log(`Fetching branches for repo: ${repo} using direct GitHub API`);

    const response = await fetch(
      `https://api.github.com/repos/${repo}/branches`,
      {
        headers: {
          'Authorization': `Bearer ${GITHUB_TOKEN}`,
          'Accept': 'application/vnd.github.v3+json',
          'User-Agent': 'Lovable-Task-Manager',
        },
      }
    );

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

    const branchesData = await response.json();
    
    // Format branches for display
    const branches = branchesData.map((branch: any) => ({
      name: branch.name,
      sha: branch.commit.sha,
    }));

    console.log(`Found ${branches.length} branches`);

    return new Response(
      JSON.stringify({ branches }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Error in get-github-branches:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
