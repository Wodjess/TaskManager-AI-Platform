import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.56.0';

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
    const GITLAB_TOKEN = Deno.env.get('GITLAB_TOKEN');
    const GITLAB_URL = Deno.env.get('GITLAB_URL') || 'https://git.swifttask.ru';
    const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!GITLAB_TOKEN || !SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      console.error('Missing required environment variables');
      return new Response(
        JSON.stringify({ error: 'Server configuration error' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log('Starting full project documentation scan...');
    
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    // Create a job record
    const { data: jobData, error: jobError } = await supabase
      .from('documentation_updates')
      .insert({
        run_date: new Date().toISOString(),
        status: 'scanning',
        details: [{ status: 'scanning', message: 'Сканирование всех репозиториев...' }]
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
      GITLAB_TOKEN,
      GITLAB_URL,
      supabase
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
  gitlabToken: string,
  gitlabUrl: string,
  supabase: any
) {
  try {
    console.log('Fetching all GitLab projects...');
    
    // Fetch all projects
    let allProjects: any[] = [];
    let page = 1;
    const perPage = 100;

    while (true) {
      const response = await fetch(
        `${gitlabUrl}/api/v4/projects?min_access_level=10&per_page=${perPage}&page=${page}`,
        {
          headers: {
            'PRIVATE-TOKEN': gitlabToken,
            'Content-Type': 'application/json',
          },
        }
      );

      if (!response.ok) {
        console.error('Failed to fetch projects:', await response.text());
        break;
      }

      const projects = await response.json();
      if (projects.length === 0) break;
      
      allProjects = [...allProjects, ...projects];
      page++;
      
      if (projects.length < perPage) break;
    }

    console.log(`Found ${allProjects.length} projects`);

    // Collect all files from all repositories
    const allFiles: Array<{
      repo_name: string;
      branch_name: string;
      file_path: string;
      project_id: number;
    }> = [];

    for (const project of allProjects) {
      try {
        // Get default branch
        const branchName = project.default_branch || 'main';
        
        // Fetch repository tree
        const treeResponse = await fetch(
          `${gitlabUrl}/api/v4/projects/${project.id}/repository/tree?ref=${branchName}&recursive=true&per_page=1000`,
          {
            headers: {
              'PRIVATE-TOKEN': gitlabToken,
              'Content-Type': 'application/json',
            },
          }
        );

        if (!treeResponse.ok) {
          console.log(`Skipping project ${project.name}: ${treeResponse.status}`);
          continue;
        }

        const tree = await treeResponse.json();
        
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
            project_id: project.id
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

    // Add files to queue in batches
    const batchSize = 100;
    for (let i = 0; i < allFiles.length; i += batchSize) {
      const batch = allFiles.slice(i, i + batchSize).map(file => ({
        job_id: jobId,
        repo_name: file.repo_name,
        branch_name: file.branch_name,
        file_path: file.file_path,
        status: 'pending'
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
