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
    const GITLAB_TOKEN = Deno.env.get('GITLAB_TOKEN');
    const GITLAB_URL = Deno.env.get('GITLAB_URL') || 'https://git.swifttask.ru';
    
    if (!GITLAB_TOKEN) {
      console.error('GITLAB_TOKEN is not set');
      return new Response(
        JSON.stringify({ error: 'GitLab token not configured' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log('Fetching projects from GitLab...');

    // Fetch all accessible projects (min_access_level=10 = Guest level)
    const response = await fetch(
      `${GITLAB_URL}/api/v4/projects?min_access_level=10&per_page=100&order_by=last_activity_at`,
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
      if (response.status === 401) {
        errorMessage = 'GitLab токен недействителен или отсутствует';
      } else if (response.status === 403) {
        errorMessage = 'Нет прав доступа. Проверьте разрешения GitLab токена.';
      }
      
      return new Response(
        JSON.stringify({ error: errorMessage }),
        { status: response.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const projects = await response.json();
    
    // Format projects for display (matching GitHub format for compatibility)
    const formattedRepos = projects.map((project: any) => ({
      name: project.name,
      full_name: project.path_with_namespace,
      description: project.description,
      default_branch: project.default_branch,
      visibility: project.visibility,
      last_activity_at: project.last_activity_at,
    }));

    console.log(`Found ${formattedRepos.length} projects`);

    return new Response(
      JSON.stringify({ repos: formattedRepos }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Error in get-gitlab-repos:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
