import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// UTF-8 safe base64 decoding
const decodeBase64Utf8 = (b64: string): string => {
  try {
    const binary = atob(b64.replace(/\n/g, ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8').decode(bytes);
  } catch (e) {
    console.error('Base64 decode failed', e);
    return '';
  }
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { repo, commitSha, branch } = await req.json();
    
    if (!repo || !commitSha) {
      return new Response(
        JSON.stringify({ error: 'Repository and commit SHA are required' }),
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

    console.log(`Fetching commit files for repo: ${repo}, commit: ${commitSha}`);

    const encodedRepo = encodeURIComponent(repo);

    // Fetch commit details from GitLab API
    const commitResponse = await fetch(
      `${GITLAB_URL}/api/v4/projects/${encodedRepo}/repository/commits/${commitSha}`,
      {
        headers: {
          'PRIVATE-TOKEN': GITLAB_TOKEN,
          'Content-Type': 'application/json',
        },
      }
    );

    if (!commitResponse.ok) {
      const errorText = await commitResponse.text();
      console.error('GitLab API error:', commitResponse.status, errorText);
      
      let errorMessage = `GitLab API error: ${commitResponse.status}`;
      if (commitResponse.status === 404) {
        errorMessage = `Коммит "${commitSha}" не найден в репозитории "${repo}"`;
      } else if (commitResponse.status === 401) {
        errorMessage = 'GitLab токен недействителен или отсутствует';
      } else if (commitResponse.status === 403) {
        errorMessage = 'Нет прав доступа к репозиторию';
      }
      
      return new Response(
        JSON.stringify({ error: errorMessage }),
        { status: commitResponse.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const commit = await commitResponse.json();

    // Fetch commit diff to get list of changed files
    const diffResponse = await fetch(
      `${GITLAB_URL}/api/v4/projects/${encodedRepo}/repository/commits/${commitSha}/diff`,
      {
        headers: {
          'PRIVATE-TOKEN': GITLAB_TOKEN,
          'Content-Type': 'application/json',
        },
      }
    );

    if (!diffResponse.ok) {
      console.error('GitLab diff API error:', diffResponse.status);
      return new Response(
        JSON.stringify({ error: 'Failed to fetch commit diff' }),
        { status: diffResponse.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const diffs = await diffResponse.json();
    
    // Format files and fetch full content for each file
    const filesWithContent = await Promise.all(
      diffs.map(async (diff: any) => {
        const filename = diff.new_path || diff.old_path;
        let content = '';

        const status = diff.deleted_file ? 'removed' : diff.new_file ? 'added' : 'modified';
        const additions = diff.diff ? diff.diff.split('\n').filter((l: string) => l.startsWith('+')).length : 0;
        const deletions = diff.diff ? diff.diff.split('\n').filter((l: string) => l.startsWith('-')).length : 0;

        if (!diff.deleted_file) {
          try {
            const encodedPath = encodeURIComponent(filename);
            const contentResponse = await fetch(
              `${GITLAB_URL}/api/v4/projects/${encodedRepo}/repository/files/${encodedPath}?ref=${commitSha}`,
              {
                headers: {
                  'PRIVATE-TOKEN': GITLAB_TOKEN,
                  'Content-Type': 'application/json',
                },
              }
            );

            if (contentResponse.ok) {
              const fileData = await contentResponse.json();
              if (fileData.content) {
                content = decodeBase64Utf8(fileData.content);
              }
            } else {
              console.warn(`Could not fetch content for ${filename}: ${contentResponse.status}`);
            }
          } catch (e) {
            console.error(`Error fetching ${filename}:`, e);
          }
        }
        
        return {
          filename,
          status,
          additions,
          deletions,
          changes: additions + deletions,
          patch: diff.diff || '',
          content,
        };
      })
    );

    console.log(`Found ${filesWithContent.length} files in commit`);

    // Fetch build_and_run.sh from repository root
    let buildScript = '';
    try {
      const buildScriptResp = await fetch(
        `${GITLAB_URL}/api/v4/projects/${encodedRepo}/repository/files/${encodeURIComponent('build_and_run.sh')}?ref=${branch || commitSha}`,
        {
          headers: {
            'PRIVATE-TOKEN': GITLAB_TOKEN,
            'Content-Type': 'application/json',
          },
        }
      );

      if (buildScriptResp.ok) {
        const buildScriptData = await buildScriptResp.json();
        if (buildScriptData.content) {
          buildScript = decodeBase64Utf8(buildScriptData.content);
          console.log('Successfully fetched build_and_run.sh');
        }
      } else {
        console.warn(`build_and_run.sh not found (${buildScriptResp.status})`);
      }
    } catch (e) {
      console.warn('Error fetching build_and_run.sh:', e);
    }

    return new Response(
      JSON.stringify({ 
        files: filesWithContent,
        commit: {
          sha: commit.id,
          message: commit.message,
          author: commit.author_name,
          date: commit.authored_date,
          url: commit.web_url,
          branch: branch || 'неизвестна',
        },
        buildScript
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
