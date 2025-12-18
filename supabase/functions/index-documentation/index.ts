import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.56.0';
import { getWorkspaceContextFromToken, type GitProvider } from '../_shared/workspace-utils.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const DOCUMENTATION_PROJECT = "Documentation";

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      console.error('Missing Supabase environment variables');
      return new Response(
        JSON.stringify({ error: 'Server configuration error' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    // Try to get workspace context from user token
    let gitProvider: GitProvider | null = null;
    let openaiKey: string | null = null;
    let workspaceId: string | null = null;
    const authHeader = req.headers.get('Authorization');
    
    if (authHeader) {
      const token = authHeader.replace('Bearer ', '');
      const context = await getWorkspaceContextFromToken(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, token);
      if (context) {
        gitProvider = context.gitProvider;
        openaiKey = context.secrets.OPENAI_KEY || null;
        workspaceId = context.workspaceId;
        console.log(`Using workspace context, Git provider: ${gitProvider?.type}, workspaceId: ${workspaceId}`);
      }
    }

    // Fall back to global env if no workspace context
    if (!gitProvider) {
      const GITLAB_TOKEN = Deno.env.get('GITLAB_TOKEN');
      const GITLAB_URL = Deno.env.get('GITLAB_URL') || 'https://git.swifttask.ru';
      const GITHUB_TOKEN = Deno.env.get('GITHUB_TOKEN');
      
      if (GITLAB_TOKEN) {
        gitProvider = { type: 'gitlab', token: GITLAB_TOKEN, url: GITLAB_URL };
      } else if (GITHUB_TOKEN) {
        gitProvider = { type: 'github', token: GITHUB_TOKEN, url: 'https://api.github.com' };
      }
      console.log('Using global Git provider');
    }

    if (!openaiKey) {
      openaiKey = Deno.env.get('OPENAI_KEY') || null;
    }

    if (!gitProvider) {
      return new Response(
        JSON.stringify({ error: 'No Git provider configured' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (!openaiKey) {
      return new Response(
        JSON.stringify({ error: 'OPENAI_KEY not configured (required for embeddings)' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log('Starting documentation indexing...');

    // Find Documentation project
    let docProject: any = null;
    
    if (gitProvider.type === 'gitlab') {
      const projectsResponse = await fetch(
        `${gitProvider.url}/api/v4/projects?search=${encodeURIComponent(DOCUMENTATION_PROJECT)}&min_access_level=10`,
        {
          headers: {
            'PRIVATE-TOKEN': gitProvider.token,
            'Content-Type': 'application/json',
          },
        }
      );

      if (!projectsResponse.ok) {
        console.error('GitLab API error:', await projectsResponse.text());
        return new Response(
          JSON.stringify({ error: 'Failed to find Documentation project' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      const projects = await projectsResponse.json();
      docProject = projects.find((p: any) => p.name === DOCUMENTATION_PROJECT);
    } else {
      // GitHub
      const repoResponse = await fetch(
        `${gitProvider.url}/repos/${DOCUMENTATION_PROJECT}`,
        {
          headers: {
            'Authorization': `token ${gitProvider.token}`,
            'Accept': 'application/vnd.github.v3+json',
          },
        }
      );

      if (repoResponse.ok) {
        docProject = await repoResponse.json();
      }
    }

    if (!docProject) {
      return new Response(
        JSON.stringify({ error: 'Documentation project not found' }),
        { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Fetch all files from repository tree
    console.log('Fetching file tree...');
    let txtFiles: any[] = [];
    
    if (gitProvider.type === 'gitlab') {
      const treeResponse = await fetch(
        `${gitProvider.url}/api/v4/projects/${docProject.id}/repository/tree?recursive=true&per_page=1000`,
        {
          headers: {
            'PRIVATE-TOKEN': gitProvider.token,
            'Content-Type': 'application/json',
          },
        }
      );

      if (!treeResponse.ok) {
        console.error('GitLab API error:', await treeResponse.text());
        return new Response(
          JSON.stringify({ error: 'Failed to fetch repository tree' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      const treeData = await treeResponse.json();
      txtFiles = treeData.filter(
        (file: any) => file.type === 'blob' && file.path.endsWith('.txt')
      );
    } else {
      // GitHub
      const treeResponse = await fetch(
        `${gitProvider.url}/repos/${docProject.full_name}/git/trees/main?recursive=1`,
        {
          headers: {
            'Authorization': `token ${gitProvider.token}`,
            'Accept': 'application/vnd.github.v3+json',
          },
        }
      );

      if (!treeResponse.ok) {
        console.error('GitHub API error:', await treeResponse.text());
        return new Response(
          JSON.stringify({ error: 'Failed to fetch repository tree' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      const treeData = await treeResponse.json();
      txtFiles = (treeData.tree || [])
        .filter((file: any) => file.type === 'blob' && file.path.endsWith('.txt'))
        .map((file: any) => ({ path: file.path, id: file.sha }));
    }

    console.log(`Found ${txtFiles.length} .txt files`);

    // Get existing embeddings for this workspace
    let existingQuery = supabase
      .from('documentation_embeddings')
      .select('file_path, file_sha');
    
    if (workspaceId) {
      existingQuery = existingQuery.eq('workspace_id', workspaceId);
    }
    
    const { data: existingEmbeddings } = await existingQuery;

    const existingMap = new Map(
      (existingEmbeddings || []).map(e => [e.file_path, e.file_sha])
    );

    let indexed = 0, updated = 0, errors = 0;

    // Process files in batches
    const batchSize = 10;
    for (let i = 0; i < txtFiles.length; i += batchSize) {
      const batch = txtFiles.slice(i, i + batchSize);
      
      await Promise.all(
        batch.map(async (file: any) => {
          try {
            const existingSha = existingMap.get(file.path);

            // Fetch file content
            let content = '';
            
            if (gitProvider!.type === 'gitlab') {
              const encodedPath = encodeURIComponent(file.path);
              const contentResponse = await fetch(
                `${gitProvider!.url}/api/v4/projects/${docProject.id}/repository/files/${encodedPath}?ref=main`,
                {
                  headers: {
                    'PRIVATE-TOKEN': gitProvider!.token,
                    'Content-Type': 'application/json',
                  },
                }
              );

              if (!contentResponse.ok) {
                console.error(`Failed to fetch ${file.path}`);
                errors++;
                return;
              }

              const fileData = await contentResponse.json();
              // UTF-8 safe base64 decoding
              try {
                const binary = atob(fileData.content.replace(/\n/g, ''));
                const bytes = new Uint8Array(binary.length);
                for (let i = 0; i < binary.length; i++) {
                  bytes[i] = binary.charCodeAt(i);
                }
                content = new TextDecoder('utf-8').decode(bytes);
              } catch (e) {
                console.error(`Base64 decode error for ${file.path}:`, e);
                errors++;
                return;
              }
            } else {
              // GitHub
              const contentResponse = await fetch(
                `${gitProvider!.url}/repos/${docProject.full_name}/contents/${file.path}`,
                {
                  headers: {
                    'Authorization': `token ${gitProvider!.token}`,
                    'Accept': 'application/vnd.github.v3+json',
                  },
                }
              );

              if (!contentResponse.ok) {
                console.error(`Failed to fetch ${file.path}`);
                errors++;
                return;
              }

              const fileData = await contentResponse.json();
              try {
                const binary = atob(fileData.content.replace(/\n/g, ''));
                const bytes = new Uint8Array(binary.length);
                for (let i = 0; i < binary.length; i++) {
                  bytes[i] = binary.charCodeAt(i);
                }
                content = new TextDecoder('utf-8').decode(bytes);
              } catch (e) {
                console.error(`Base64 decode error for ${file.path}:`, e);
                errors++;
                return;
              }
            }

            // Create embedding
            const embeddingResponse = await fetch('https://api.openai.com/v1/embeddings', {
              method: 'POST',
              headers: {
                'Authorization': `Bearer ${openaiKey}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                model: 'text-embedding-3-large',
                dimensions: 1536,
                input: content,
              }),
            });

            if (!embeddingResponse.ok) {
              errors++;
              return;
            }

            const embeddingData = await embeddingResponse.json();
            const embedding = embeddingData.data[0].embedding;

            await supabase
              .from('documentation_embeddings')
              .upsert({
                file_path: file.path,
                file_sha: file.id,
                content,
                embedding,
                workspace_id: workspaceId,
                updated_at: new Date().toISOString(),
              }, { onConflict: 'file_path,workspace_id' });

            existingSha ? updated++ : indexed++;
          } catch (error) {
            console.error(`Error processing ${file.path}:`, error);
            errors++;
          }
        })
      );

      if (i + batchSize < txtFiles.length) {
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }

    // Delete obsolete embeddings for this workspace
    const currentFilePaths = new Set(txtFiles.map((f: any) => f.path));
    const toDelete = Array.from(existingMap.keys()).filter(path => !currentFilePaths.has(path));
    
    let actualDeleted = 0;
    if (toDelete.length > 0) {
      console.log(`Attempting to delete ${toDelete.length} obsolete embeddings...`);
      
      const deleteBatchSize = 50;
      for (let i = 0; i < toDelete.length; i += deleteBatchSize) {
        const batch = toDelete.slice(i, i + deleteBatchSize);
        let deleteQuery = supabase
          .from('documentation_embeddings')
          .delete()
          .in('file_path', batch);
        
        if (workspaceId) {
          deleteQuery = deleteQuery.eq('workspace_id', workspaceId);
        }
        
        const { error } = await deleteQuery;
        
        if (error) {
          console.error(`Error deleting batch ${i}-${i + batch.length}:`, error);
        } else {
          actualDeleted += batch.length;
        }
      }
      
      console.log(`Total deleted: ${actualDeleted} of ${toDelete.length} targeted`);
    }

    return new Response(
      JSON.stringify({ success: true, summary: { total: txtFiles.length, indexed, updated, deleted: actualDeleted, errors } }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Error in index-documentation:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
