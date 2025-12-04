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

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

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

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

  // Parse request body for custom date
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

  // Background task for long-running operation
  const backgroundTask = async () => {
    const updates: DocumentationUpdate[] = [];

    console.log(`Starting documentation update for changes from ${sinceDate} to ${untilDate}`);

    try {
      // Step 1: Get all repositories from The-BM-AI organization
      console.log('Fetching repositories from organization...');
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
        console.error('Failed to fetch repositories:', await reposResponse.text());
        return;
      }

      const repos = await reposResponse.json();
      console.log(`Found ${repos.length} repositories`);

      // Filter out the Documentation repo itself
      const sourceRepos = repos.filter((repo: any) => repo.name !== 'Documentation');
      console.log(`Processing ${sourceRepos.length} source repositories`);

      // Collect all changed files
      const changedFiles: ChangedFile[] = [];

      // Step 2: For each repo, get branches and selected day's commits
      for (const repo of sourceRepos) {
        console.log(`Processing repo: ${repo.full_name}`);
        
        // Get all branches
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
          console.error(`Failed to fetch branches for ${repo.full_name}`);
          continue;
        }

        const branches = await branchesResponse.json();
        console.log(`Found ${branches.length} branches in ${repo.name}`);

        // Step 3: For each branch, get selected day's commits
        for (const branch of branches) {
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
            console.error(`Failed to fetch commits for ${repo.full_name}/${branch.name}`);
            continue;
          }

          const commits = await commitsResponse.json();
          
          if (commits.length === 0) continue;
          
          console.log(`Found ${commits.length} commits in ${repo.name}/${branch.name}`);

          // Step 4: Get changed files from each commit
          for (const commit of commits) {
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
              // Check if file has supported extension
              const hasSupported = SUPPORTED_EXTENSIONS.some(ext => 
                file.filename.endsWith(ext)
              );
              
              if (hasSupported && file.status !== 'removed') {
                // Check if we already have this file in the list
                const exists = changedFiles.some(
                  f => f.filename === file.filename && f.repo === repo.name && f.branch === branch.name
                );
                
                if (!exists) {
                  changedFiles.push({
                    filename: file.filename,
                    repo: repo.name,
                    branch: branch.name,
                  });
                }
              }
            }
          }
          
          // Small delay to avoid rate limits
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      }

      console.log(`Total unique changed files: ${changedFiles.length}`);

      if (changedFiles.length === 0) {
        console.log('No files to update documentation for');
        
        // Log the run
        await supabase.from('documentation_updates').insert({
          run_date: new Date().toISOString(),
          files_processed: 0,
          files_success: 0,
          files_error: 0,
          details: [],
        });
        
        return;
      }

      // Step 5: Process each changed file
      let successCount = 0;
      let errorCount = 0;

      for (const file of changedFiles) {
        try {
          console.log(`Processing: ${file.repo}/${file.branch}/${file.filename}`);

          // Get full file content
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
            console.error(`Failed to fetch content for ${file.filename}`);
            updates.push({ ...file, status: 'error', error_message: 'Failed to fetch file content' });
            errorCount++;
            continue;
          }

          const fileContent = await contentResponse.text();
          console.log(`Fetched content for ${file.filename} (${fileContent.length} chars)`);

          // Step 6: Generate documentation using gpt-5.1-codex
          const documentation = await generateDocumentation(
            OPENAI_KEY,
            file.filename,
            file.repo,
            file.branch,
            fileContent
          );

          if (!documentation) {
            updates.push({ ...file, status: 'error', error_message: 'Failed to generate documentation' });
            errorCount++;
            continue;
          }

          console.log(`Generated documentation for ${file.filename}`);

          // Step 7: Write to Documentation repo
          const docPath = `${file.repo}/${file.branch}/${file.filename}.Doc(1).txt`;
          const success = await writeToDocumentationRepo(
            GITHUB_TOKEN,
            docPath,
            documentation
          );

          if (success) {
            updates.push({ ...file, status: 'success' });
            successCount++;
            console.log(`Successfully wrote documentation: ${docPath}`);
          } else {
            updates.push({ ...file, status: 'error', error_message: 'Failed to write to Documentation repo' });
            errorCount++;
          }

          // Delay between files to avoid rate limits
          await new Promise(resolve => setTimeout(resolve, 2000));
        } catch (error) {
          console.error(`Error processing ${file.filename}:`, error);
          updates.push({ 
            ...file, 
            status: 'error', 
            error_message: error instanceof Error ? error.message : 'Unknown error' 
          });
          errorCount++;
        }
      }

      // Log the run to database
      await supabase.from('documentation_updates').insert({
        run_date: new Date().toISOString(),
        files_processed: changedFiles.length,
        files_success: successCount,
        files_error: errorCount,
        details: updates,
      });

      console.log(`Documentation update complete: ${successCount} success, ${errorCount} errors`);

      // Step 8: Trigger index-documentation to update embeddings
      if (successCount > 0) {
        console.log('Triggering documentation re-indexing...');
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
            console.log('Documentation re-indexing triggered successfully');
          } else {
            console.error('Failed to trigger re-indexing:', await indexResponse.text());
          }
        } catch (indexError) {
          console.error('Error triggering re-indexing:', indexError);
        }
      }
    } catch (error) {
      console.error('Error in background task:', error);
      
      // Log the error
      await supabase.from('documentation_updates').insert({
        run_date: new Date().toISOString(),
        files_processed: 0,
        files_success: 0,
        files_error: 1,
        details: [{ error: error instanceof Error ? error.message : 'Unknown error' }],
      });
    }
  };

  // @ts-ignore - EdgeRuntime.waitUntil is available in Supabase Edge Functions
  EdgeRuntime.waitUntil(backgroundTask());

  return new Response(
    JSON.stringify({ status: 'started', message: 'Documentation update started in background' }),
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

    console.log(`Calling gpt-5.1-codex for ${filename}...`);

    const response = await fetch('https://api.openai.com/v1/responses', {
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

    if (!response.ok) {
      const errorText = await response.text();
      console.error(`OpenAI API error for ${filename}:`, errorText);
      return null;
    }

    const data = await response.json();
    
    // Extract message output from response
    const messageOutput = data.output?.find((item: any) => item.type === 'message');
    if (!messageOutput?.content?.[0]?.text) {
      console.error(`No message output in response for ${filename}`);
      return null;
    }

    return messageOutput.content[0].text;
  } catch (error) {
    console.error(`Error generating documentation for ${filename}:`, error);
    return null;
  }
}

async function writeToDocumentationRepo(
  token: string,
  path: string,
  content: string
): Promise<boolean> {
  try {
    const contentBase64 = btoa(unescape(encodeURIComponent(content)));
    
    // Check if file already exists to get SHA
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
      }
    } catch {
      // File doesn't exist, that's fine
    }

    // Create or update file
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
      console.error(`Failed to write to ${path}:`, errorText);
      return false;
    }

    return true;
  } catch (error) {
    console.error(`Error writing to ${path}:`, error);
    return false;
  }
}
