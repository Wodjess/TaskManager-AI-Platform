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
    const { repo, commitSha, branch } = await req.json();
    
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

    // Try to detect branch if not provided
    let detectedBranch = branch;
    if (!detectedBranch) {
      try {
        const branchesResponse = await fetch(
          `https://api.github.com/repos/${repo}/commits/${commitSha}/branches-where-head`,
          {
            headers: {
              'Authorization': `Bearer ${GITHUB_TOKEN}`,
              'Accept': 'application/vnd.github.v3+json',
              'User-Agent': 'Lovable-Task-Manager',
            },
          }
        );
        
        if (branchesResponse.ok) {
          const branches = await branchesResponse.json();
          if (branches && branches.length > 0) {
            // Use the first branch (usually main/master)
            detectedBranch = branches[0].name;
            console.log(`Detected branch: ${detectedBranch}`);
          }
        }
      } catch (e) {
        console.warn('Could not detect branch:', e);
      }
    }

    // Helper: decode base64 to utf-8 string
    const decodeBase64 = (b64: string): string => {
      try {
        const binary = atob(b64.replace(/\n/g, ''));
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return new TextDecoder('utf-8').decode(bytes);
      } catch (e) {
        console.error('Base64 decode failed', e);
        return '';
      }
    };
    
    // Format files and fetch full content for each file (prefer Contents API)
    const filesWithContent = await Promise.all(
      commit.files.map(async (file: any) => {
        let content = '';

        if (file.status !== 'removed') {
          // First try the Contents API to get full file content for a specific ref
          try {
            const contentsResp = await fetch(
              `https://api.github.com/repos/${repo}/contents/${encodeURIComponent(file.filename)}?ref=${encodeURIComponent(detectedBranch || commitSha)}`,
              {
                headers: {
                  'Authorization': `Bearer ${GITHUB_TOKEN}`,
                  'Accept': 'application/vnd.github.v3+json',
                  'User-Agent': 'Lovable-Task-Manager',
                },
              }
            );

            if (contentsResp.ok) {
              const contentsJson = await contentsResp.json();
              if (contentsJson && contentsJson.content && contentsJson.encoding === 'base64') {
                content = decodeBase64(contentsJson.content);
              } else if (contentsJson && contentsJson.download_url) {
                const dl = await fetch(contentsJson.download_url, {
                  headers: {
                    'Authorization': `Bearer ${GITHUB_TOKEN}`,
                    'User-Agent': 'Lovable-Task-Manager',
                  },
                });
                if (dl.ok) content = await dl.text();
              }
            } else {
              console.warn(`Contents API failed for ${file.filename} (${contentsResp.status}), will try raw_url`);
            }
          } catch (e) {
            console.warn(`Contents API error for ${file.filename}:`, e);
          }

          // Fallback to raw_url if content still empty
          if (!content && file.raw_url) {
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
              }
            } catch (e) {
              console.error(`Raw fetch failed for ${file.filename}:`, e);
            }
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
          content,
        };
      })
    );

    console.log(`Found ${filesWithContent.length} files in commit`);

    // Fetch build_and_run.sh from repository root
    let buildScript = '';
    try {
      const buildScriptResp = await fetch(
        `https://api.github.com/repos/${repo}/contents/build_and_run.sh?ref=${encodeURIComponent(detectedBranch || commitSha)}`,
        {
          headers: {
            'Authorization': `Bearer ${GITHUB_TOKEN}`,
            'Accept': 'application/vnd.github.v3+json',
            'User-Agent': 'Lovable-Task-Manager',
          },
        }
      );

      if (buildScriptResp.ok) {
        const buildScriptJson = await buildScriptResp.json();
        if (buildScriptJson && buildScriptJson.content && buildScriptJson.encoding === 'base64') {
          buildScript = decodeBase64(buildScriptJson.content);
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
          sha: commit.sha,
          message: commit.commit.message,
          author: commit.commit.author.name,
          date: commit.commit.author.date,
          url: commit.html_url,
          branch: detectedBranch || 'неизвестна',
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
