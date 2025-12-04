import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.56.0';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const SUPPORTED_EXTENSIONS = ['.cs', '.py', '.js', '.sh'];
const DOCUMENTATION_REPO = 'The-BM-AI/Documentation';
const ORG_NAME = 'The-BM-AI';
const MAX_RETRIES = 3;
const RETRY_DELAY = 2000;

interface ChangedFile {
  filename: string;
  repo: string;
  branch: string;
  content?: string;
}

interface DocumentationUpdate {
  repo: string;
  branch: string;
  filename: string;
  status: 'success' | 'error' | 'processing';
  error_message?: string;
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
    console.error('Failed to access organization repos:', orgResponse.status, errorText);
    return { 
      valid: false, 
      error: `Cannot read organization repos (${orgResponse.status}): ${errorText}` 
    };
  }

  const repoResponse = await fetch(
    `https://api.github.com/repos/${DOCUMENTATION_REPO}`,
    {
      headers: {
        'Authorization': `Bearer ${token}`,
        'Accept': 'application/vnd.github.v3+json',
      },
    }
  );

  if (!repoResponse.ok) {
    const errorText = await repoResponse.text();
    console.error('Failed to access Documentation repo:', repoResponse.status, errorText);
    return { 
      valid: false, 
      error: `Cannot access Documentation repo (${repoResponse.status}): ${errorText}` 
    };
  }

  const repoData = await repoResponse.json();
  
  if (!repoData.permissions?.push) {
    console.error('Token does not have write permissions to Documentation repo');
    return { 
      valid: false, 
      error: 'GitHub token does not have write (push) permissions to Documentation repo. Please update the token with Contents: Read and write permission.' 
    };
  }

  console.log('GitHub token verification successful - has read/write access');
  return { valid: true };
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const GITHUB_TOKEN = Deno.env.get('GITHUB_TOKEN');
  const OPENAI_KEY = Deno.env.get('OPENAI_KEY');
  const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  const missingVars: string[] = [];
  if (!GITHUB_TOKEN) missingVars.push('GITHUB_TOKEN');
  if (!OPENAI_KEY) missingVars.push('OPENAI_KEY');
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
  try {
    const body = await req.json().catch(() => ({}));
    if (body.date) {
      targetDate = new Date(body.date);
      targetDate.setHours(0, 0, 0, 0);
    } else {
      targetDate = new Date();
      targetDate.setHours(0, 0, 0, 0);
    }
  } catch {
    targetDate = new Date();
    targetDate.setHours(0, 0, 0, 0);
  }

  const sinceDate = targetDate.toISOString();
  const untilDate = new Date(targetDate.getTime() + 24 * 60 * 60 * 1000).toISOString();

  console.log(`Starting documentation update for date: ${sinceDate} to ${untilDate}`);

  // Create initial job record
  const { data: jobRecord, error: jobError } = await supabase
    .from('documentation_updates')
    .insert({
      run_date: new Date().toISOString(),
      files_processed: 0,
      files_success: 0,
      files_error: 0,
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

  // Background task for long-running operation
  const backgroundTask = async () => {
    const updates: DocumentationUpdate[] = [];
    const startTime = Date.now();

    // Helper to update job status
    const updateJobStatus = async (
      filesProcessed: number,
      filesSuccess: number,
      filesError: number,
      details: any[],
      currentFile?: string
    ) => {
      const statusDetails = currentFile 
        ? [{ status: 'processing', currentFile, message: `Обрабатывается: ${currentFile}` }, ...details]
        : details;
      
      await supabase
        .from('documentation_updates')
        .update({
          files_processed: filesProcessed,
          files_success: filesSuccess,
          files_error: filesError,
          details: statusDetails,
        })
        .eq('id', jobId);
    };

    console.log(`[START] Documentation update for changes from ${sinceDate} to ${untilDate}`);

    try {
      console.log('[STEP 1] Fetching repositories from organization...');
      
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
          const errorText = await reposResponse.text();
          throw new Error(`Failed to fetch repositories: ${reposResponse.status} - ${errorText}`);
        }

        return await reposResponse.json();
      });

      console.log(`[INFO] Found ${repos.length} repositories`);

      const sourceRepos = repos.filter((repo: any) => repo.name !== 'Documentation');
      console.log(`[INFO] Processing ${sourceRepos.length} source repositories`);

      const changedFiles: ChangedFile[] = [];

      for (const repo of sourceRepos) {
        console.log(`[REPO] Processing: ${repo.full_name}`);
        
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

          console.log(`[INFO] Found ${branches.length} branches in ${repo.name}`);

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

              if (!commitsResponse.ok) {
                console.warn(`[WARN] Failed to fetch commits for ${repo.full_name}/${branch.name}: ${commitsResponse.status}`);
                continue;
              }

              const commits = await commitsResponse.json();
              
              if (commits.length === 0) continue;
              
              console.log(`[BRANCH] ${repo.name}/${branch.name}: ${commits.length} commits`);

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
                        console.log(`[FILE] Added: ${repo.name}/${branch.name}/${file.filename}`);
                      }
                    }
                  }
                } catch (commitError) {
                  console.warn(`[WARN] Error processing commit ${commit.sha}:`, commitError);
                }
              }
              
              await new Promise(resolve => setTimeout(resolve, 100));
            } catch (branchError) {
              console.warn(`[WARN] Error processing branch ${branch.name}:`, branchError);
            }
          }
        } catch (repoError) {
          console.error(`[ERROR] Failed to process repo ${repo.full_name}:`, repoError);
        }
      }

      console.log(`[STEP 2] Total unique changed files: ${changedFiles.length}`);

      // Update job with total files count
      await updateJobStatus(changedFiles.length, 0, 0, [
        { status: 'found', message: `Найдено ${changedFiles.length} файлов для обработки` }
      ]);

      if (changedFiles.length === 0) {
        console.log('[INFO] No files to update documentation for');
        await updateJobStatus(0, 0, 0, [
          { status: 'complete', message: 'Не найдено изменённых файлов за выбранную дату' }
        ]);
        return;
      }

      let successCount = 0;
      let errorCount = 0;

      for (let i = 0; i < changedFiles.length; i++) {
        const file = changedFiles[i];
        const progress = `[${i + 1}/${changedFiles.length}]`;
        const currentFilePath = `${file.repo}/${file.branch}/${file.filename}`;
        
        // Update status to show current file being processed
        await updateJobStatus(
          changedFiles.length, 
          successCount, 
          errorCount, 
          updates,
          currentFilePath
        );
        
        try {
          console.log(`${progress} Processing: ${currentFilePath}`);

          const fileContent = await withRetry(async () => {
            const contentResponse = await fetch(
              `https://api.github.com/repos/${ORG_NAME}/${file.repo}/contents/${file.filename}?ref=${file.branch}`,
              {
                headers: {
                  'Authorization': `Bearer ${GITHUB_TOKEN}`,
                  'Accept': 'application/vnd.github.v3.raw',
                },
              }
            );

            if (!contentResponse.ok) {
              throw new Error(`Failed to fetch content: ${contentResponse.status}`);
            }

            return await contentResponse.text();
          });

          console.log(`${progress} Fetched content (${fileContent.length} chars)`);

          const documentation = await generateDocumentation(
            OPENAI_KEY,
            file.filename,
            file.repo,
            file.branch,
            fileContent
          );

          if (!documentation) {
            updates.push({ ...file, status: 'error', error_message: 'Failed to generate documentation (OpenAI error)' });
            errorCount++;
            await updateJobStatus(changedFiles.length, successCount, errorCount, updates);
            continue;
          }

          console.log(`${progress} Generated documentation (${documentation.length} chars)`);

          const docPath = `${file.repo}/${file.branch}/${file.filename}.Doc(1).txt`;
          
          const writeResult = await writeToDocumentationRepo(
            GITHUB_TOKEN,
            docPath,
            documentation
          );

          if (writeResult.success) {
            updates.push({ ...file, status: 'success' });
            successCount++;
            console.log(`${progress} ✓ Successfully wrote: ${docPath}`);
          } else {
            updates.push({ ...file, status: 'error', error_message: writeResult.error || 'Failed to write to Documentation repo' });
            errorCount++;
            console.error(`${progress} ✗ Failed to write: ${docPath} - ${writeResult.error}`);
          }

          // Update progress after each file
          await updateJobStatus(changedFiles.length, successCount, errorCount, updates);

          await new Promise(resolve => setTimeout(resolve, 2000));
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : 'Unknown error';
          console.error(`${progress} ✗ Error processing ${file.filename}: ${errorMessage}`);
          updates.push({ 
            ...file, 
            status: 'error', 
            error_message: errorMessage
          });
          errorCount++;
          await updateJobStatus(changedFiles.length, successCount, errorCount, updates);
        }
      }

      const duration = Math.round((Date.now() - startTime) / 1000);
      
      // Final update
      await updateJobStatus(changedFiles.length, successCount, errorCount, [
        { status: 'complete', message: `Завершено за ${duration}с` },
        ...updates
      ]);

      console.log(`[COMPLETE] Documentation update finished in ${duration}s: ${successCount} success, ${errorCount} errors`);

      if (successCount > 0) {
        console.log('[STEP 3] Triggering documentation re-indexing...');
        try {
          const indexResponse = await fetch(
            `${SUPABASE_URL}/functions/v1/index-documentation`,
            {
              method: 'POST',
              headers: {
                'Authorization': `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({}),
            }
          );
          
          if (indexResponse.ok) {
            console.log('[INFO] Documentation re-indexing triggered successfully');
          } else {
            console.error('[ERROR] Failed to trigger re-indexing:', await indexResponse.text());
          }
        } catch (indexError) {
          console.error('[ERROR] Error triggering re-indexing:', indexError);
        }
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error('[FATAL] Error in background task:', errorMessage);
      
      await supabase
        .from('documentation_updates')
        .update({
          files_processed: 0,
          files_success: 0,
          files_error: 1,
          details: [{ status: 'error', error: errorMessage, stage: 'background_task' }],
        })
        .eq('id', jobId);
    }
  };

  // @ts-ignore - EdgeRuntime.waitUntil is available in Supabase Edge Functions
  EdgeRuntime.waitUntil(backgroundTask());

  return new Response(
    JSON.stringify({ 
      status: 'started', 
      message: 'Documentation update started in background',
      job_id: jobId,
      date_range: { from: sinceDate, to: untilDate }
    }),
    { status: 202, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
  );
});

async function generateDocumentation(
  apiKey: string,
  filename: string,
  repo: string,
  branch: string,
  content: string
): Promise<string | null> {
  try {
    const prompt = `Ты - технический писатель. Проанализируй следующий исходный код и создай подробную документацию на русском языке.

Файл: ${filename}
Репозиторий: ${repo}
Ветка: ${branch}

Код:
\`\`\`
${content}
\`\`\`

Создай документацию в следующем формате:
1. Назначение файла/модуля
2. Основные классы/функции и их описание
3. Параметры и возвращаемые значения
4. Примеры использования (если применимо)
5. Зависимости и связи с другими модулями

Документация должна быть понятной и полезной для RAG-агента. Используй форматирование с заголовками для структурирования информации.`;

    console.log(`[OPENAI] Calling gpt-5.1-codex for ${filename}...`);

    const response = await withRetry(async () => {
      const res = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'gpt-5.1-codex',
          max_output_tokens: 16000,
          reasoning: { effort: 'high' },
          input: prompt,
          text: {
            format: { type: 'text' }
          }
        }),
      });

      if (!res.ok) {
        const errorText = await res.text();
        throw new Error(`OpenAI API error: ${res.status} - ${errorText}`);
      }

      return res;
    });

    const data = await response.json();
    
    const messageOutput = data.output?.find((item: any) => item.type === 'message');
    if (!messageOutput?.content?.[0]?.text) {
      console.error(`[OPENAI] No message output in response for ${filename}`);
      return null;
    }

    return messageOutput.content[0].text;
  } catch (error) {
    console.error(`[OPENAI] Error generating documentation for ${filename}:`, error);
    return null;
  }
}

async function writeToDocumentationRepo(
  token: string,
  path: string,
  content: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const contentBase64 = btoa(unescape(encodeURIComponent(content)));
    
    let sha: string | undefined;
    try {
      const existingResponse = await fetch(
        `https://api.github.com/repos/${DOCUMENTATION_REPO}/contents/${path}`,
        {
          headers: {
            'Authorization': `Bearer ${token}`,
            'Accept': 'application/vnd.github.v3+json',
          },
        }
      );
      
      if (existingResponse.ok) {
        const existingData = await existingResponse.json();
        sha = existingData.sha;
        console.log(`[GITHUB] File exists, will update (sha: ${sha.substring(0, 7)})`);
      } else {
        console.log(`[GITHUB] File does not exist, will create`);
      }
    } catch {
      // File doesn't exist, that's fine
    }

    const result = await withRetry(async () => {
      const response = await fetch(
        `https://api.github.com/repos/${DOCUMENTATION_REPO}/contents/${path}`,
        {
          method: 'PUT',
          headers: {
            'Authorization': `Bearer ${token}`,
            'Accept': 'application/vnd.github.v3+json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            message: `Auto-update documentation for ${path}`,
            content: contentBase64,
            ...(sha ? { sha } : {}),
          }),
        }
      );

      if (!response.ok) {
        const errorText = await response.text();
        let errorMessage = `GitHub API error: ${response.status}`;
        
        try {
          const errorJson = JSON.parse(errorText);
          if (errorJson.message) {
            errorMessage = errorJson.message;
          }
        } catch {
          errorMessage += ` - ${errorText}`;
        }
        
        throw new Error(errorMessage);
      }

      return response;
    });

    return { success: true };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error(`[GITHUB] Error writing to ${path}:`, errorMessage);
    return { success: false, error: errorMessage };
  }
}
