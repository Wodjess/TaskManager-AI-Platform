import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.56.0';
import { getWorkspaceContextFromToken, fetchRepos, fetchBranches, type GitProvider } from '../_shared/workspace-utils.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const SUPPORTED_EXTENSIONS = ['.cs', '.py', '.js', '.jsx', '.ts', '.tsx', '.sh'];
const MAX_FILE_SIZE = 100000; // 100KB max per file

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
    let workspaceId: string | null = null;
    const authHeader = req.headers.get('Authorization');
    
    if (authHeader) {
      const token = authHeader.replace('Bearer ', '');
      const context = await getWorkspaceContextFromToken(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, token);
      if (context) {
        gitProvider = context.gitProvider;
        workspaceId = context.workspaceId || null;
        console.log(`Using workspace Git provider: ${gitProvider?.type}, workspace: ${workspaceId}`);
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

    if (!gitProvider) {
      return new Response(
        JSON.stringify({ error: 'No Git provider configured' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log('Starting full project documentation scan...');

    // Create a job record with workspace_id
    const { data: jobData, error: jobError } = await supabase
      .from('documentation_updates')
      .insert({
        run_date: new Date().toISOString(),
        status: 'scanning',
        details: [{ status: 'scanning', message: 'Сканирование всех репозиториев...' }],
        workspace_id: workspaceId,
      })
      .select()
      .single();

    if (jobError) {
      console.error('Error creating job:', jobError);
      throw new Error('Failed to create job record');
    }

    const jobId = jobData.id;
    console.log(`Created job: ${jobId}`);

    // Start background processing
    EdgeRuntime.waitUntil(processAllRepositories(
      jobId,
      gitProvider,
      supabase,
      SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY,
      workspaceId
    ));

    return new Response(
      JSON.stringify({ 
        success: true, 
        job_id: jobId,
        message: 'Полное сканирование проекта запущено. Это может занять несколько часов.'
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Error in full-project-documentation:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});

async function processAllRepositories(
  jobId: string,
  gitProvider: GitProvider,
  supabase: any,
  supabaseUrl: string,
  supabaseKey: string,
  workspaceId: string | null
) {
  try {
    console.log(`Fetching all projects from ${gitProvider.type}...`);
    
    // Fetch all projects using workspace-utils
    const allProjects = await fetchRepos(gitProvider);
    console.log(`Found ${allProjects.length} projects`);

    // Collect all files from all repositories
    const allFiles: Array<{
      repo_name: string;
      branch_name: string;
      file_path: string;
    }> = [];

    for (const project of allProjects) {
      try {
        // Get branches
        const branches = await fetchBranches(gitProvider, project.name);
        const defaultBranch = branches.find(b => b.name === project.default_branch) || branches[0];
        const branchName = defaultBranch?.name || 'main';
        
        // Fetch repository tree
        let tree: any[] = [];
        
        if (gitProvider.type === 'gitlab') {
          const treeResponse = await fetch(
            `${gitProvider.url}/api/v4/projects/${encodeURIComponent(project.full_name || project.name)}/repository/tree?ref=${branchName}&recursive=true&per_page=1000`,
            {
              headers: {
                'PRIVATE-TOKEN': gitProvider.token,
                'Content-Type': 'application/json',
              },
            }
          );

          if (!treeResponse.ok) {
            console.log(`Skipping project ${project.name}: ${treeResponse.status}`);
            continue;
          }

          tree = await treeResponse.json();
        } else {
          // GitHub
          const treeResponse = await fetch(
            `${gitProvider.url}/repos/${project.full_name}/git/trees/${branchName}?recursive=1`,
            {
              headers: {
                'Authorization': `token ${gitProvider.token}`,
                'Accept': 'application/vnd.github.v3+json',
              },
            }
          );

          if (!treeResponse.ok) {
            console.log(`Skipping project ${project.name}: ${treeResponse.status}`);
            continue;
          }

          const treeData = await treeResponse.json();
          tree = (treeData.tree || []).map((item: any) => ({
            path: item.path,
            type: item.type === 'blob' ? 'blob' : 'tree',
          }));
        }
        
        // Filter files by extension
        const supportedFiles = tree.filter((item: any) => {
          if (item.type !== 'blob') return false;
          return SUPPORTED_EXTENSIONS.some(ext => item.path.endsWith(ext));
        });

        console.log(`Project ${project.name}: ${supportedFiles.length} supported files`);

        for (const file of supportedFiles) {
          allFiles.push({
            repo_name: project.name,
            branch_name: branchName,
            file_path: file.path,
          });
        }
      } catch (error) {
        console.error(`Error processing project ${project.name}:`, error);
      }
    }

    console.log(`Total files to process: ${allFiles.length}`);

    // Update job with total files
    await supabase
      .from('documentation_updates')
      .update({
        status: 'processing',
        total_files: allFiles.length,
        details: [{ status: 'found', message: `Найдено ${allFiles.length} файлов для обработки` }]
      })
      .eq('id', jobId);

    // Add files to queue in batches with workspace_id
    const batchSize = 100;
    for (let i = 0; i < allFiles.length; i += batchSize) {
      const batch = allFiles.slice(i, i + batchSize).map(file => ({
        job_id: jobId,
        repo_name: file.repo_name,
        branch_name: file.branch_name,
        file_path: file.file_path,
        status: 'pending',
        workspace_id: workspaceId,
      }));

      const { error } = await supabase
        .from('documentation_queue')
        .insert(batch);

      if (error) {
        console.error('Error inserting queue batch:', error);
      }
    }

    console.log(`Added ${allFiles.length} files to documentation queue`);

  } catch (error) {
    console.error('Error in processAllRepositories:', error);
    
    await supabase
      .from('documentation_updates')
      .update({
        status: 'error',
        details: [{ status: 'error', message: error instanceof Error ? error.message : 'Unknown error' }]
      })
      .eq('id', jobId);
  }
}
