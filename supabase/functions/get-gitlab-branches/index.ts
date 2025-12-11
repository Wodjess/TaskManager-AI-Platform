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
    const { repo } = await req.json();
    
    if (!repo) {
      return new Response(
        JSON.stringify({ error: 'Repository is required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const GITLAB_TOKEN = Deno.env.get('GITLAB_TOKEN');
    const GITLAB_URL = Deno.env.get('GITLAB_URL') || 'https://git.swifttask.ru';
    
    if (!GITLAB_TOKEN) {
      console.error('GITLAB_TOKEN is not set');
      return new Response(
        JSON.stringify({ error: 'GitLab token not configured' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log(`Fetching branches for repo: ${repo}`);

    // GitLab requires URL-encoded project path
    const encodedRepo = encodeURIComponent(repo);

    // Fetch branches from GitLab API (per_page=100 to get all branches)
    const response = await fetch(
      `${GITLAB_URL}/api/v4/projects/${encodedRepo}/repository/branches?per_page=100`,
      {
        headers: {
          'PRIVATE-TOKEN': GITLAB_TOKEN,
          'Content-Type': 'application/json',
        },
      }
    );

    if (!response.ok) {
      const errorText = await response.text();
      console.error('GitLab API error:', response.status, errorText);
      
      let errorMessage = `GitLab API error: ${response.status}`;
      if (response.status === 404) {
        errorMessage = `Репозиторий "${repo}" не найден. Проверьте название репозитория и права доступа токена.`;
      } else if (response.status === 401) {
        errorMessage = 'GitLab токен недействителен или отсутствует';
      } else if (response.status === 403) {
        errorMessage = 'Нет прав доступа к репозиторию. Проверьте разрешения GitLab токена.';
      }
      
      return new Response(
        JSON.stringify({ error: errorMessage }),
        { status: response.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const branches = await response.json();
    
    // Format branches for display (GitLab format is different from GitHub)
    const formattedBranches = branches.map((branch: any) => ({
      name: branch.name,
      sha: branch.commit.id,
    }));

    console.log(`Found ${formattedBranches.length} branches`);

    return new Response(
      JSON.stringify({ branches: formattedBranches }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Error in get-gitlab-branches:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
