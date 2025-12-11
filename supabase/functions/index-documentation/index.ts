import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.56.0';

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
    const GITLAB_TOKEN = Deno.env.get('GITLAB_TOKEN');
    const GITLAB_URL = Deno.env.get('GITLAB_URL') || 'https://git.swifttask.ru';
    const OPENAI_KEY = Deno.env.get('OPENAI_KEY');
    const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!GITLAB_TOKEN || !OPENAI_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      console.error('Missing required environment variables');
      return new Response(
        JSON.stringify({ error: 'Server configuration error' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log('Starting documentation indexing...');

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    // Find Documentation project
    const projectsResponse = await fetch(
      `${GITLAB_URL}/api/v4/projects?search=${encodeURIComponent(DOCUMENTATION_PROJECT)}&min_access_level=10`,
      {
        headers: {
          'PRIVATE-TOKEN': GITLAB_TOKEN,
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
    const docProject = projects.find((p: any) => p.name === DOCUMENTATION_PROJECT);

    if (!docProject) {
      return new Response(
        JSON.stringify({ error: 'Documentation project not found' }),
        { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Fetch all files from repository tree
    console.log('Fetching file tree from GitLab...');
    const treeResponse = await fetch(
      `${GITLAB_URL}/api/v4/projects/${docProject.id}/repository/tree?recursive=true&per_page=1000`,
      {
        headers: {
          'PRIVATE-TOKEN': GITLAB_TOKEN,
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
    const txtFiles = treeData.filter(
      (file: any) => file.type === 'blob' && file.path.endsWith('.txt')
    );

    console.log(`Found ${txtFiles.length} .txt files`);

    // Get existing embeddings
    const { data: existingEmbeddings } = await supabase
      .from('documentation_embeddings')
      .select('file_path, file_sha');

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
            const encodedPath = encodeURIComponent(file.path);
            const contentResponse = await fetch(
              `${GITLAB_URL}/api/v4/projects/${docProject.id}/repository/files/${encodedPath}?ref=main`,
              {
                headers: {
                  'PRIVATE-TOKEN': GITLAB_TOKEN,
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
            let content = '';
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

            // Create embedding
            const embeddingResponse = await fetch('https://api.openai.com/v1/embeddings', {
              method: 'POST',
              headers: {
                'Authorization': `Bearer ${OPENAI_KEY}`,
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
                updated_at: new Date().toISOString(),
              }, { onConflict: 'file_path' });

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

    // Delete obsolete embeddings
    const currentFilePaths = new Set(txtFiles.map((f: any) => f.path));
    const toDelete = Array.from(existingMap.keys()).filter(path => !currentFilePaths.has(path));
    
    let actualDeleted = 0;
    if (toDelete.length > 0) {
      console.log(`Attempting to delete ${toDelete.length} obsolete embeddings...`);
      console.log('Files to delete:', toDelete.slice(0, 10), toDelete.length > 10 ? `... and ${toDelete.length - 10} more` : '');
      
      // Delete in batches to avoid issues with large IN clauses
      const deleteBatchSize = 50;
      for (let i = 0; i < toDelete.length; i += deleteBatchSize) {
        const batch = toDelete.slice(i, i + deleteBatchSize);
        const { error, count } = await supabase
          .from('documentation_embeddings')
          .delete()
          .in('file_path', batch);
        
        if (error) {
          console.error(`Error deleting batch ${i}-${i + batch.length}:`, error);
        } else {
          actualDeleted += batch.length;
          console.log(`Deleted batch ${i + 1}-${i + batch.length} of ${toDelete.length}`);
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
