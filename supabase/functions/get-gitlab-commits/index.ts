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
    const { repo, branch = 'main', author } = await req.json();
    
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

    console.log(`Fetching commits for repo: ${repo}, branch: ${branch}, author: ${author || 'all'}`);

    const encodedRepo = encodeURIComponent(repo);
    
    // Build query params for GitLab
    const params = new URLSearchParams({
      ref_name: branch,
      per_page: '20',
    });
    
    if (author) {
      params.append('author', author);
    }

    const response = await fetch(
      `${GITLAB_URL}/api/v4/projects/${encodedRepo}/repository/commits?${params}`,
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
        errorMessage = `Репозиторий "${repo}" или ветка "${branch}" не найдены. Проверьте названия.`;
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

    const commits = await response.json();
    
    // Format commits for display (GitLab format)
    const formattedCommits = commits.map((commit: any) => ({
      sha: commit.id,
      message: commit.message,
      author: commit.author_name,
      date: commit.authored_date,
      url: commit.web_url,
    }));

    console.log(`Found ${formattedCommits.length} commits`);

    return new Response(
      JSON.stringify({ commits: formattedCommits }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Error in get-gitlab-commits:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
