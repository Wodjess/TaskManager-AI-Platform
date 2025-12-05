import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.56.0';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const SUPPORTED_EXTENSIONS = ['.cs', '.py', '.js', '.sh'];
const ORG_NAME = 'The-BM-AI';
const MAX_RETRIES = 3;
const RETRY_DELAY = 2000;

interface ChangedFile {
  filename: string;
  repo: string;
  branch: string;
  content?: string;
}

// Retry wrapper for transient errors
async function withRetry<T>(
  fn: () => Promise<T>,
  retries: number = MAX_RETRIES,
  delay: number = RETRY_DELAY
): Promise<T> {
  let lastError: Error | null = null;
  
  for (let i = 0; i < retries; i++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      console.log(`Attempt ${i + 1}/${retries} failed: ${lastError.message}`);
      
      if (i < retries - 1) {
        await new Promise(resolve => setTimeout(resolve, delay * (i + 1)));
      }
    }
  }
  
  throw lastError;
}

// Verify GitHub token has required permissions
async function verifyGitHubAccess(token: string): Promise<{ valid: boolean; error?: string }> {
  console.log('Verifying GitHub token permissions...');
  
  const orgResponse = await fetch(
    `https://api.github.com/orgs/${ORG_NAME}/repos?per_page=1`,
    {
      headers: {
        'Authorization': `Bearer ${token}`,
        'Accept': 'application/vnd.github.v3+json',
      },
    }
  );

  if (!orgResponse.ok) {
    const errorText = await orgResponse.text();
    return { 
      valid: false, 
      error: `Cannot read organization repos (${orgResponse.status}): ${errorText}` 
    };
  }

  console.log('GitHub token verification successful');
  return { valid: true };
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const GITHUB_TOKEN = Deno.env.get('GITHUB_TOKEN');
  const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  const missingVars: string[] = [];
  if (!GITHUB_TOKEN) missingVars.push('GITHUB_TOKEN');
  if (!SUPABASE_URL) missingVars.push('SUPABASE_URL');
  if (!SUPABASE_SERVICE_ROLE_KEY) missingVars.push('SUPABASE_SERVICE_ROLE_KEY');

  if (missingVars.length > 0) {
    console.error('Missing required environment variables:', missingVars.join(', '));
    return new Response(
      JSON.stringify({ error: `Missing environment variables: ${missingVars.join(', ')}` }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  const tokenCheck = await verifyGitHubAccess(GITHUB_TOKEN);
  if (!tokenCheck.valid) {
    console.error('GitHub token verification failed:', tokenCheck.error);
    return new Response(
      JSON.stringify({ error: tokenCheck.error }),
      { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

  let targetDate: Date;
  let days = 1;
  try {
    const body = await req.json().catch(() => ({}));
    days = body.days && [1, 3, 7].includes(body.days) ? body.days : 1;
    if (body.date) {
      targetDate = new Date(body.date);
      targetDate.setHours(23, 59, 59, 999);
    } else {
      targetDate = new Date();
      targetDate.setHours(23, 59, 59, 999);
    }
  } catch {
    targetDate = new Date();
    targetDate.setHours(23, 59, 59, 999);
  }

  // Calculate date range: from (targetDate - days + 1) to targetDate
  const sinceDateTime = new Date(targetDate);
  sinceDateTime.setDate(sinceDateTime.getDate() - (days - 1));
  sinceDateTime.setHours(0, 0, 0, 0);
  
  const sinceDate = sinceDateTime.toISOString();
  const untilDate = targetDate.toISOString();

  console.log(`Starting documentation scan for ${days} day(s): ${sinceDate} to ${untilDate}`);

  // Create job record
  const { data: jobRecord, error: jobError } = await supabase
    .from('documentation_updates')
    .insert({
      run_date: new Date().toISOString(),
      files_processed: 0,
      files_success: 0,
      files_error: 0,
      status: 'scanning',
      details: [{ status: 'scanning', message: 'Сканирование репозиториев...' }],
    })
    .select()
    .single();

  if (jobError) {
    console.error('Failed to create job record:', jobError);
    return new Response(
      JSON.stringify({ error: 'Failed to create job record' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  const jobId = jobRecord.id;
  console.log(`Created job record: ${jobId}`);

  try {
    // Fetch all repositories
    console.log('Fetching repositories from organization...');
    
    const repos = await withRetry(async () => {
      const reposResponse = await fetch(
        `https://api.github.com/orgs/${ORG_NAME}/repos?per_page=100`,
        {
          headers: {
            'Authorization': `Bearer ${GITHUB_TOKEN}`,
            'Accept': 'application/vnd.github.v3+json',
          },
        }
      );

      if (!reposResponse.ok) {
        throw new Error(`Failed to fetch repositories: ${reposResponse.status}`);
      }

      return await reposResponse.json();
    });

    console.log(`Found ${repos.length} repositories`);

    const sourceRepos = repos.filter((repo: any) => repo.name !== 'Documentation');
    const changedFiles: ChangedFile[] = [];

    // Scan for changed files
    for (const repo of sourceRepos) {
      console.log(`Scanning: ${repo.full_name}`);
      
      try {
        const branches = await withRetry(async () => {
          const branchesResponse = await fetch(
            `https://api.github.com/repos/${repo.full_name}/branches?per_page=100`,
            {
              headers: {
                'Authorization': `Bearer ${GITHUB_TOKEN}`,
                'Accept': 'application/vnd.github.v3+json',
              },
            }
          );

          if (!branchesResponse.ok) {
            throw new Error(`Failed to fetch branches: ${branchesResponse.status}`);
          }

          return await branchesResponse.json();
        });

        for (const branch of branches) {
          try {
            const commitsResponse = await fetch(
              `https://api.github.com/repos/${repo.full_name}/commits?sha=${branch.name}&since=${sinceDate}&until=${untilDate}&per_page=100`,
              {
                headers: {
                  'Authorization': `Bearer ${GITHUB_TOKEN}`,
                  'Accept': 'application/vnd.github.v3+json',
                },
              }
            );

            if (!commitsResponse.ok) continue;

            const commits = await commitsResponse.json();
            if (commits.length === 0) continue;

            console.log(`${repo.name}/${branch.name}: ${commits.length} commits`);

            for (const commit of commits) {
              try {
                const commitDetailsResponse = await fetch(
                  `https://api.github.com/repos/${repo.full_name}/commits/${commit.sha}`,
                  {
                    headers: {
                      'Authorization': `Bearer ${GITHUB_TOKEN}`,
                      'Accept': 'application/vnd.github.v3+json',
                    },
                  }
                );

                if (!commitDetailsResponse.ok) continue;

                const commitDetails = await commitDetailsResponse.json();
                
                for (const file of commitDetails.files || []) {
                  const hasSupported = SUPPORTED_EXTENSIONS.some(ext => 
                    file.filename.endsWith(ext)
                  );
                  
                  if (hasSupported && file.status !== 'removed') {
                    const exists = changedFiles.some(
                      f => f.filename === file.filename && f.repo === repo.name && f.branch === branch.name
                    );
                    
                    if (!exists) {
                      changedFiles.push({
                        filename: file.filename,
                        repo: repo.name,
                        branch: branch.name,
                      });
                      console.log(`Found: ${repo.name}/${branch.name}/${file.filename}`);
                    }
                  }
                }
              } catch (e) {
                console.warn(`Error processing commit:`, e);
              }
            }
            
            await new Promise(resolve => setTimeout(resolve, 50));
          } catch (e) {
            console.warn(`Error processing branch ${branch.name}:`, e);
          }
        }
      } catch (e) {
        console.error(`Failed to process repo ${repo.full_name}:`, e);
      }
    }

    console.log(`Total unique changed files: ${changedFiles.length}`);

    if (changedFiles.length === 0) {
      await supabase
        .from('documentation_updates')
        .update({
          status: 'complete',
          details: [{ status: 'complete', message: `Не найдено изменённых файлов за ${days === 1 ? 'выбранную дату' : `последние ${days} дней`}` }],
        })
        .eq('id', jobId);

      return new Response(
        JSON.stringify({ job_id: jobId, files_found: 0 }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Populate the queue
    console.log('Populating documentation queue...');
    
    const queueItems = changedFiles.map(file => ({
      job_id: jobId,
      file_path: file.filename,
      repo_name: file.repo,
      branch_name: file.branch,
      status: 'pending',
    }));

    const { error: queueError } = await supabase
      .from('documentation_queue')
      .insert(queueItems);

    if (queueError) {
      console.error('Failed to populate queue:', queueError);
      throw new Error('Failed to populate documentation queue');
    }

    // Update job status
    await supabase
      .from('documentation_updates')
      .update({
        status: 'processing',
        files_processed: changedFiles.length,
        total_files: changedFiles.length,
        details: [{ status: 'found', message: `Найдено ${changedFiles.length} файлов за ${days === 1 ? 'день' : `${days} дней`}. Обработка начнётся автоматически каждые 2 минуты.` }],
      })
      .eq('id', jobId);

    console.log(`Queue populated with ${changedFiles.length} items. Job ID: ${jobId}`);

    return new Response(
      JSON.stringify({ 
        job_id: jobId, 
        files_found: changedFiles.length,
        message: `Найдено ${changedFiles.length} файлов. Обработка по очереди каждые 2 минуты.`
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error('Error scanning repositories:', errorMessage);

    await supabase
      .from('documentation_updates')
      .update({
        status: 'error',
        details: [{ status: 'error', error: errorMessage }],
      })
      .eq('id', jobId);

    return new Response(
      JSON.stringify({ error: errorMessage }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
