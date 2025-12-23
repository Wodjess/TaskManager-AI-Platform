import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.56.0';
import { getWorkspaceContextFromToken, fetchRepos, fetchBranches, fetchCommits, fetchCommitDiff, type GitProvider } from '../_shared/workspace-utils.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const SUPPORTED_EXTENSIONS = ['.cs', '.py', '.js', '.sh'];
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

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    console.error('Missing Supabase environment variables');
    return new Response(
      JSON.stringify({ error: 'Missing Supabase environment variables' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

  // Try to get workspace context from user token or header
  let gitProvider: GitProvider | null = null;
  let workspaceId: string | null = null;
  const authHeader = req.headers.get('Authorization');
  const workspaceIdHeader = req.headers.get('x-workspace-id');
  
  // Check for workspace ID from header (for cron job calls)
  if (workspaceIdHeader) {
    workspaceId = workspaceIdHeader;
    console.log(`Using workspace ID from header: ${workspaceId}`);
    
    // Fetch Git provider for this workspace
    const { data: secrets } = await supabase
      .from('workspace_secrets')
      .select('secret_key, secret_value')
      .eq('workspace_id', workspaceId);
    
    if (secrets && secrets.length > 0) {
      const secretMap: Record<string, string> = {};
      secrets.forEach(s => { secretMap[s.secret_key] = s.secret_value; });
      
      if (secretMap['GITLAB_TOKEN'] && secretMap['GITLAB_URL']) {
        gitProvider = {
          type: 'gitlab',
          token: secretMap['GITLAB_TOKEN'],
          baseUrl: secretMap['GITLAB_URL'],
        };
      } else if (secretMap['GITHUB_TOKEN']) {
        gitProvider = {
          type: 'github',
          token: secretMap['GITHUB_TOKEN'],
          baseUrl: 'https://api.github.com',
        };
      }
    }
    console.log(`Using workspace Git provider: ${gitProvider?.type}, workspace: ${workspaceId}`);
  } else if (authHeader) {
    const token = authHeader.replace('Bearer ', '');
    const context = await getWorkspaceContextFromToken(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, token);
    if (context) {
      gitProvider = context.gitProvider;
      workspaceId = context.workspaceId || null;
      console.log(`Using workspace Git provider: ${gitProvider?.type}, workspace: ${workspaceId}`);
    }
  }

    // No fallback to global tokens - require workspace context
    if (!gitProvider) {
      return new Response(
        JSON.stringify({ error: 'No Git provider configured for this workspace. Please configure GITLAB_TOKEN+GITLAB_URL or GITHUB_TOKEN in workspace secrets.' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

  if (!gitProvider) {
    return new Response(
      JSON.stringify({ error: 'No Git provider configured' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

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

  console.log(`Starting documentation scan for ${days} day(s) using ${gitProvider.type}`);

  // Create job record with workspace_id
  const { data: jobRecord, error: jobError } = await supabase
    .from('documentation_updates')
    .insert({
      run_date: new Date().toISOString(),
      files_processed: 0,
      files_success: 0,
      files_error: 0,
      status: 'scanning',
      details: [{ status: 'scanning', message: 'Сканирование репозиториев...' }],
      workspace_id: workspaceId,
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
    console.log('Fetching repositories...');
    const repos = await withRetry(() => fetchRepos(gitProvider!));
    console.log(`Found ${repos.length} repositories`);

    // Filter out Documentation repo
    const sourceRepos = repos.filter(repo => repo.name !== 'Documentation');
    const changedFiles: ChangedFile[] = [];

    // Scan for changed files
    for (const repo of sourceRepos) {
      console.log(`Scanning: ${repo.name}`);
      
      try {
        const branches = await withRetry(() => fetchBranches(gitProvider!, repo.full_name || repo.name));

        for (const branch of branches) {
          try {
            const commits = await fetchCommits(gitProvider!, repo.full_name || repo.name, branch.name, { since: sinceDate });
            if (commits.length === 0) continue;

            console.log(`${repo.name}/${branch.name}: ${commits.length} commits`);

            for (const commit of commits) {
              try {
                const diffs = await fetchCommitDiff(gitProvider!, repo.full_name || repo.name, commit.sha);
                
                for (const file of diffs) {
                  const filename = file.new_path || file.filename || file.old_path;
                  const hasSupported = SUPPORTED_EXTENSIONS.some(ext => 
                    filename.endsWith(ext)
                  );
                  
                  const isDeleted = file.deleted_file || file.status === 'removed';
                  
                  if (hasSupported && !isDeleted) {
                    const exists = changedFiles.some(
                      f => f.filename === filename && f.repo === repo.name && f.branch === branch.name
                    );
                    
                    if (!exists) {
                      changedFiles.push({
                        filename,
                        repo: repo.name,
                        branch: branch.name,
                      });
                      console.log(`Found: ${repo.name}/${branch.name}/${filename}`);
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
        console.error(`Failed to process repo ${repo.name}:`, e);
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

    // Populate the queue with workspace_id
    console.log('Populating documentation queue...');
    
    const queueItems = changedFiles.map(file => ({
      job_id: jobId,
      file_path: file.filename,
      repo_name: file.repo,
      branch_name: file.branch,
      status: 'pending',
      workspace_id: workspaceId,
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
