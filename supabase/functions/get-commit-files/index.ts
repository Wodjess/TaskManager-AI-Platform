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
    const { repo, commitSha } = await req.json();
    
    if (!repo || !commitSha) {
      return new Response(
        JSON.stringify({ error: 'Repository and commit SHA are required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const GITHUB_TOKEN = Deno.env.get('GITHUB_TOKEN');
    if (!GITHUB_TOKEN) {
      console.error('GITHUB_TOKEN is not set');
      return new Response(
        JSON.stringify({ error: 'GitHub token not configured' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log(`Fetching commit files for repo: ${repo}, commit: ${commitSha}`);

    // Fetch commit details from GitHub API
    const response = await fetch(
      `https://api.github.com/repos/${repo}/commits/${commitSha}`,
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
        errorMessage = `Коммит "${commitSha}" не найден в репозитории "${repo}"`;
      } else if (response.status === 401) {
        errorMessage = 'GitHub токен недействителен или отсутствует';
      } else if (response.status === 403) {
        errorMessage = 'Нет прав доступа к репозиторию';
      }
      
      return new Response(
        JSON.stringify({ error: errorMessage }),
        { status: response.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const commit = await response.json();
    
    // Format files and fetch full content for each file
    const filesWithContent = await Promise.all(
      commit.files.map(async (file: any) => {
        let content = '';
        
        // Fetch full file content from raw_url
        if (file.raw_url && file.status !== 'removed') {
          try {
            const contentResponse = await fetch(file.raw_url, {
              headers: {
                'Authorization': `Bearer ${GITHUB_TOKEN}`,
                'Accept': 'application/vnd.github.v3.raw',
                'User-Agent': 'Lovable-Task-Manager',
              },
            });
            
            if (contentResponse.ok) {
              content = await contentResponse.text();
            } else {
              console.error(`Failed to fetch content for ${file.filename}`);
            }
          } catch (error) {
            console.error(`Error fetching content for ${file.filename}:`, error);
          }
        }
        
        return {
          filename: file.filename,
          status: file.status,
          additions: file.additions,
          deletions: file.deletions,
          changes: file.changes,
          patch: file.patch,
          raw_url: file.raw_url,
          content: content,
        };
      })
    );

    console.log(`Found ${filesWithContent.length} files in commit`);

    return new Response(
      JSON.stringify({ 
        files: filesWithContent,
        commit: {
          sha: commit.sha,
          message: commit.commit.message,
          author: commit.commit.author.name,
          date: commit.commit.author.date,
          url: commit.html_url,
        }
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Error in get-commit-files:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
