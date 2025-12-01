import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.56.0';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

interface GitHubFile {
  path: string;
  sha: string;
  type: string;
  download_url?: string;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const GITHUB_TOKEN = Deno.env.get('GITHUB_TOKEN');
    const OPENAI_KEY = Deno.env.get('OPENAI_KEY');
    const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!GITHUB_TOKEN || !OPENAI_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      console.error('Missing required environment variables');
      return new Response(
        JSON.stringify({ error: 'Server configuration error' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log('Starting documentation indexing...');

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    // Fetch all .txt files from Documentation repository recursively
    console.log('Fetching file tree from GitHub...');
    const treeResponse = await fetch(
      'https://api.github.com/repos/The-BM-AI/Documentation/git/trees/main?recursive=1',
      {
        headers: {
          'Authorization': `Bearer ${GITHUB_TOKEN}`,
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
    const txtFiles: GitHubFile[] = treeData.tree.filter(
      (file: GitHubFile) => file.type === 'blob' && file.path.endsWith('.txt')
    );

    console.log(`Found ${txtFiles.length} .txt files`);

    // Get existing embeddings
    const { data: existingEmbeddings, error: fetchError } = await supabase
      .from('documentation_embeddings')
      .select('file_path, file_sha');

    if (fetchError) {
      console.error('Error fetching existing embeddings:', fetchError);
    }

    const existingMap = new Map(
      (existingEmbeddings || []).map(e => [e.file_path, e.file_sha])
    );

    let indexed = 0;
    let updated = 0;
    let skipped = 0;
    let errors = 0;

    // Process files in batches to avoid rate limits
    const batchSize = 10;
    for (let i = 0; i < txtFiles.length; i += batchSize) {
      const batch = txtFiles.slice(i, i + batchSize);
      
      await Promise.all(
        batch.map(async (file) => {
          try {
            const existingSha = existingMap.get(file.path);

            // ALWAYS reindex: model or embedding settings may change even if SHA не меняется
            // Используем existingSha только для статистики (indexed vs updated)

            // Fetch file content
            console.log(`Fetching content for: ${file.path}`);
            const contentResponse = await fetch(
              `https://api.github.com/repos/The-BM-AI/Documentation/contents/${file.path}`,
              {
                headers: {
                  'Authorization': `Bearer ${GITHUB_TOKEN}`,
                  'Accept': 'application/vnd.github.v3.raw',
                },
              }
            );
                headers: {
                  'Authorization': `Bearer ${GITHUB_TOKEN}`,
                  'Accept': 'application/vnd.github.v3.raw',
                },
              }
            );

            if (!contentResponse.ok) {
              console.error(`Failed to fetch ${file.path}`);
              errors++;
              return;
            }

            const content = await contentResponse.text();

            // Create embedding
            console.log(`Creating embedding for: ${file.path}`);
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
              console.error(`Failed to create embedding for ${file.path}`);
              errors++;
              return;
            }

            const embeddingData = await embeddingResponse.json();
            const embedding = embeddingData.data[0].embedding;

            // Upsert to database
            const { error: upsertError } = await supabase
              .from('documentation_embeddings')
              .upsert({
                file_path: file.path,
                file_sha: file.sha,
                content: content,
                embedding: embedding,
                updated_at: new Date().toISOString(),
              }, {
                onConflict: 'file_path',
              });

            if (upsertError) {
              console.error(`Error upserting ${file.path}:`, upsertError);
              errors++;
              return;
            }

            if (existingSha) {
              console.log(`Updated: ${file.path}`);
              updated++;
            } else {
              console.log(`Indexed: ${file.path}`);
              indexed++;
            }
          } catch (error) {
            console.error(`Error processing ${file.path}:`, error);
            errors++;
          }
        })
      );

      // Small delay between batches to respect rate limits
      if (i + batchSize < txtFiles.length) {
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }

    // Delete embeddings for files that no longer exist
    const currentFilePaths = new Set(txtFiles.map(f => f.path));
    const toDelete = Array.from(existingMap.keys()).filter(path => !currentFilePaths.has(path));
    
    if (toDelete.length > 0) {
      console.log(`Deleting ${toDelete.length} obsolete embeddings...`);
      const { error: deleteError } = await supabase
        .from('documentation_embeddings')
        .delete()
        .in('file_path', toDelete);

      if (deleteError) {
        console.error('Error deleting obsolete embeddings:', deleteError);
      }
    }

    const summary = {
      total: txtFiles.length,
      indexed,
      updated,
      skipped,
      deleted: toDelete.length,
      errors,
    };

    console.log('Indexing complete:', summary);

    return new Response(
      JSON.stringify({ 
        success: true,
        summary 
      }),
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
