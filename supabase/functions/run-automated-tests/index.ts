import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { Client } from "npm:ssh2@1.15.0";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

interface TestRequest {
  repo: string;
  branch: string;
  commitSha: string;
  changedFiles: string[];
  startupCommands: string[];
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { repo, branch, commitSha, changedFiles, startupCommands }: TestRequest = await req.json();

    const SSH_HOST = Deno.env.get('SSH_HOST');
    const SSH_USER = Deno.env.get('SSH_USER');
    const SSH_PASSWORD = Deno.env.get('SSH_PASSWORD');
    const OPENAI_API_KEY = Deno.env.get('OPENAI_API_KEY');
    const GITHUB_TOKEN = Deno.env.get('GITHUB_TOKEN');

    if (!SSH_HOST || !SSH_USER || !SSH_PASSWORD) {
      throw new Error('SSH credentials not configured');
    }

    if (!OPENAI_API_KEY) {
      throw new Error('OpenAI API key not configured');
    }

    console.log(`Starting automated testing for ${repo}:${branch}`);

    // Create a streaming response
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const sendProgress = (message: string) => {
          console.log(message);
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'progress', message })}\n\n`));
        };

        const sendError = (error: string) => {
          console.error(error);
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'error', message: error })}\n\n`));
        };

        const sendComplete = (result: any) => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'complete', result })}\n\n`));
          controller.close();
        };

        try {
          sendProgress('Подключение к серверу...');

          // Fetch file contents from GitHub
          sendProgress('Загрузка содержимого файлов из GitHub...');
          const fileContents: Record<string, string> = {};
          
          for (const file of changedFiles) {
            try {
              const url = `https://api.github.com/repos/${repo}/contents/${file}?ref=${branch}`;
              const response = await fetch(url, {
                headers: {
                  'Authorization': `token ${GITHUB_TOKEN}`,
                  'Accept': 'application/vnd.github.v3+json',
                },
              });

              if (response.ok) {
                const data = await response.json();
                if (data.content) {
                  fileContents[file] = atob(data.content);
                }
              }
            } catch (error) {
              console.error(`Failed to fetch ${file}:`, error);
            }
          }

          // Generate pytest using AI
          sendProgress('Генерация pytest с помощью AI...');
          const aiPrompt = `You are an expert Python test engineer. Generate comprehensive pytest tests for the following Python files.

Repository: ${repo}
Branch: ${branch}
Commit: ${commitSha}

Files to test:
${Object.entries(fileContents).map(([filename, content]) => `
File: ${filename}
\`\`\`python
${content}
\`\`\`
`).join('\n')}

Generate pytest tests that:
1. Test all functions and methods
2. Test edge cases and error handling
3. Use fixtures where appropriate
4. Include proper assertions
5. Are comprehensive and production-ready

Return ONLY the Python code for the test files, organized as follows:
For each file, create a test file named test_<original_filename>.py

Format your response as a JSON object with this structure:
{
  "test_files": {
    "test_<filename>.py": "test code here",
    ...
  }
}`;

          const aiResponse = await fetch('https://api.openai.com/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${OPENAI_API_KEY}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              model: 'gpt-5-2025-08-07',
              messages: [
                { role: 'system', content: 'You are an expert Python test engineer who writes comprehensive pytest tests.' },
                { role: 'user', content: aiPrompt }
              ],
              max_completion_tokens: 4000,
              response_format: { type: "json_object" }
            }),
          });

          if (!aiResponse.ok) {
            throw new Error(`AI API error: ${aiResponse.statusText}`);
          }

          const aiData = await aiResponse.json();
          const testFilesData = JSON.parse(aiData.choices[0].message.content);
          const testFiles = testFilesData.test_files;

          sendProgress(`Сгенерировано ${Object.keys(testFiles).length} тестовых файлов`);

          // SSH Connection and execution
          sendProgress('Подключение к SSH серверу...');

          const sshClient = new Client();
          let testResults = '';
          let executionLog = '';

          await new Promise<void>((resolve, reject) => {
            sshClient.on('ready', async () => {
              sendProgress('SSH соединение установлено');

              try {
                // Create a unique workspace
                const workspaceId = `test_${Date.now()}`;
                const workspace = `/tmp/${workspaceId}`;

                // Execute commands sequentially
                const execCommand = (command: string): Promise<string> => {
                  return new Promise((cmdResolve, cmdReject) => {
                    sshClient.exec(command, (err: Error | undefined, stream: any) => {
                      if (err) {
                        cmdReject(err);
                        return;
                      }

                      let output = '';
                      stream.on('data', (data: Buffer) => {
                        output += data.toString();
                      });

                      stream.stderr.on('data', (data: Buffer) => {
                        output += data.toString();
                      });

                      stream.on('close', () => {
                        cmdResolve(output);
                      });
                    });
                  });
                };

                // Create workspace
                sendProgress('Создание рабочей директории...');
                await execCommand(`mkdir -p ${workspace}`);

                // Clone repository
                sendProgress('Клонирование репозитория...');
                const cloneUrl = GITHUB_TOKEN 
                  ? `https://${GITHUB_TOKEN}@github.com/${repo}.git`
                  : `https://github.com/${repo}.git`;
                
                executionLog += await execCommand(`cd ${workspace} && git clone -b ${branch} ${cloneUrl} repo 2>&1`);
                sendProgress('Репозиторий склонирован');

                // Navigate to repo
                const repoPath = `${workspace}/repo`;

                // Run startup commands
                for (const cmd of startupCommands) {
                  sendProgress(`Выполнение: ${cmd}`);
                  executionLog += await execCommand(`cd ${repoPath} && ${cmd} 2>&1`);
                }

                // Install pytest if not installed
                sendProgress('Установка pytest...');
                executionLog += await execCommand(`cd ${repoPath} && pip install pytest pytest-asyncio 2>&1`);

                // Create test files
                sendProgress('Создание тестовых файлов...');
                for (const [filename, content] of Object.entries(testFiles)) {
                  const testFilePath = `${repoPath}/tests/${filename}`;
                  await execCommand(`mkdir -p ${repoPath}/tests`);
                  
                  // Escape content for shell
                  const escapedContent = (content as string).replace(/'/g, "'\\''");
                  await execCommand(`cat > ${testFilePath} << 'EOL'
${content}
EOL`);
                  sendProgress(`Создан тест: ${filename}`);
                }

                // Run pytest
                sendProgress('Запуск pytest...');
                testResults = await execCommand(`cd ${repoPath} && python -m pytest tests/ -v --tb=short 2>&1`);

                // Cleanup
                sendProgress('Очистка...');
                await execCommand(`rm -rf ${workspace}`);

                sshClient.end();
                resolve();
              } catch (error) {
                sshClient.end();
                reject(error);
              }
            });

            sshClient.on('error', (err: Error) => {
              reject(err);
            });

            sshClient.connect({
              host: SSH_HOST,
              port: 22,
              username: SSH_USER,
              password: SSH_PASSWORD,
            });
          });

          sendProgress('Тестирование завершено');
          sendComplete({
            testResults,
            executionLog,
            testFiles: Object.keys(testFiles),
          });

        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : String(error);
          sendError(`Ошибка: ${errorMessage}`);
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        ...corsHeaders,
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      },
    });

  } catch (error) {
    console.error('Error in run-automated-tests:', error);
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
