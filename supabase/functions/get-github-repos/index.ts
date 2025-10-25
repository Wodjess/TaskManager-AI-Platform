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
    let org = 'The-BM-AI';
    try {
      const body = await req.json();
      if (body?.org) org = body.org;
    } catch (_) {
      // No body provided, use default org
    }

    const GITHUB_TOKEN = Deno.env.get('GITHUB_TOKEN');
    if (!GITHUB_TOKEN) {
      console.error('GITHUB_TOKEN is not set');
      return new Response(
        JSON.stringify({ error: 'GitHub token not configured' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log(`Fetching repos for org: ${org}`);

    const response = await fetch(
      `https://api.github.com/orgs/${org}/repos?per_page=100&type=all&sort=updated`,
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
        errorMessage = `Организация "${org}" не найдена или недоступна.`;
      } else if (response.status === 401) {
        errorMessage = 'GitHub токен недействителен или отсутствует';
      } else if (response.status === 403) {
        errorMessage = 'Нет прав доступа к репозиториям организации. Проверьте разрешения GitHub токена.';
      }

      return new Response(
        JSON.stringify({ error: errorMessage }),
        { status: response.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const repos = await response.json();
    const formatted = repos.map((r: any) => ({
      name: r.name,
      full_name: r.full_name,
      private: r.private,
      html_url: r.html_url,
      default_branch: r.default_branch,
    }));

    console.log(`Found ${formatted.length} repos`);

    return new Response(
      JSON.stringify({ repos: formatted }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Error in get-github-repos:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});