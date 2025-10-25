import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { Client } from "npm:ssh2@1.15.0";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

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
  taskId?: string | null;
  taskTitle?: string;
  taskDescription?: string;
}

interface ChatMessage {
  role: string;
  content: string;
  tool_calls?: any[];
  tool_call_id?: string;
  name?: string;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { repo, branch, commitSha, changedFiles, startupCommands, taskId, taskTitle, taskDescription }: TestRequest = await req.json();

    const SSH_HOST = Deno.env.get('SSH_HOST');
    const SSH_USER = Deno.env.get('SSH_USER');
    const SSH_PASSWORD = Deno.env.get('SSH_PASSWORD');
    const OPENAI_API_KEY = Deno.env.get('OPENAI_KEY');
    const GITHUB_TOKEN = Deno.env.get('GITHUB_TOKEN');
    const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
    const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY');

    const authHeader = req.headers.get('Authorization') ?? '';
    const supabase = createClient(SUPABASE_URL!, SUPABASE_ANON_KEY!, {
      global: { headers: { Authorization: authHeader } },
    });

    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    if (!SSH_HOST || !SSH_USER || !SSH_PASSWORD) {
      throw new Error('SSH credentials not configured');
    }

    if (!OPENAI_API_KEY) {
      throw new Error('OpenAI API key not configured');
    }

    console.log(`Starting automated testing for ${repo}:${branch}`);

    // Track current run for shutdown cleanup
    let currentRunId: string | null = null;
    
    // Handle function shutdown to finalize incomplete runs
    addEventListener('beforeunload', async () => {
      if (currentRunId) {
        console.log('Function shutting down, finalizing run:', currentRunId);
        try {
          await supabase
            .from('test_runs')
            .update({
              status: 'completed',
              tests_passed: false,
              summary: 'Тестирование прервано из-за ограничения времени выполнения',
              ended_at: new Date().toISOString()
            })
            .eq('id', currentRunId);
        } catch (e) {
          console.error('Failed to finalize run on shutdown:', e);
        }
      }
    });

    // Create SSH client once
    const sshClient = new Client();
    let sshConnected = false;
    const workspaceId = `test_${Date.now()}`;
    const workspace = `/tmp/${workspaceId}`;

    // Helper to execute SSH commands
    const execSSHCommand = (command: string): Promise<string> => {
      return new Promise((resolve, reject) => {
        if (!sshConnected) {
          reject(new Error('SSH not connected'));
          return;
        }

        sshClient.exec(command, (err: Error | undefined, stream: any) => {
          if (err) {
            reject(err);
            return;
          }

          let output = '';
          let errorOutput = '';

          stream.on('data', (data: Buffer) => {
            output += data.toString();
          });

          stream.stderr.on('data', (data: Buffer) => {
            errorOutput += data.toString();
          });

          stream.on('close', (code: number) => {
            const fullOutput = output + (errorOutput ? '\n[STDERR]\n' + errorOutput : '');
            resolve(fullOutput || `Command executed with exit code ${code}`);
          });
        });
      });
    };

    // Connect SSH
    await new Promise<void>((resolve, reject) => {
      sshClient.on('ready', () => {
        sshConnected = true;
        resolve();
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

    // Create streaming response
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const sendMessage = (type: string, data: any) => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type, ...data })}\n\n`));
        };

          let runId: string | null = null;
          let finalized = false;

        try {
          // Create test run record
          const { data: testRun, error: runError } = await supabase
            .from('test_runs')
            .insert({
              user_id: user.id,
              task_id: taskId,
              repo,
              branch,
              commit_sha: commitSha,
              startup_commands: startupCommands,
              changed_files: changedFiles,
              status: 'running'
            })
            .select()
            .single();

          if (runError) throw runError;
          runId = testRun.id;
          currentRunId = testRun.id; // Track for shutdown handler

          sendMessage('run_started', { run_id: runId });

          const saveMessage = async (role: string, content: string) => {
            if (runId) {
              await supabase.from('test_run_messages').insert({
                run_id: runId,
                user_id: user.id,
                role,
                content
              });
            }
          };

          const finalizeRun = async (opts: { status: 'completed' | 'failed'; tests_passed?: boolean; total_commands?: number; summary?: string; sendEvent?: boolean; }) => {
            if (!runId) return;
            await supabase
              .from('test_runs')
              .update({
                status: opts.status,
                tests_passed: typeof opts.tests_passed === 'boolean' ? opts.tests_passed : null,
                total_commands: typeof opts.total_commands === 'number' ? opts.total_commands : null,
                summary: opts.summary ?? null,
                ended_at: new Date().toISOString()
              })
              .eq('id', runId);

            finalized = true;
            currentRunId = null; // Clear to prevent double finalization
            if (opts.sendEvent) {
              sendMessage('complete', {
                summary: opts.summary ?? '',
                tests_passed: !!opts.tests_passed,
                total_commands: opts.total_commands ?? 0,
              });
            }
          };

          sendMessage('chat', { 
            role: 'system', 
            content: '🔧 Подключение к серверу установлено' 
          });
          await saveMessage('system', '🔧 Подключение к серверу установлено');

          // Setup workspace and repo directory
          sendMessage('chat', { 
            role: 'system', 
            content: `📁 Создание рабочей директории: ${workspace}` 
          });
          await saveMessage('system', `📁 Создание рабочей директории: ${workspace}`);
          const repoPath = `${workspace}/repo`;
          await execSSHCommand(`mkdir -p ${repoPath}`);

          // Clone repository
          sendMessage('chat', { 
            role: 'system', 
            content: `🔄 Клонирование репозитория ${repo}...` 
          });
          const cloneUrl = GITHUB_TOKEN 
            ? `https://${GITHUB_TOKEN}@github.com/${repo}.git`
            : `https://github.com/${repo}.git`;
          
          await execSSHCommand(`git clone -b ${branch} ${cloneUrl} ${repoPath} 2>&1`);

          // Ensure correct branch and commit are checked out
          sendMessage('chat', { role: 'system', content: `🔁 Переключение на ветку ${branch} и коммит ${commitSha}...` });
          await execSSHCommand(`cd ${repoPath} && git fetch origin ${branch} 2>&1`);
          await execSSHCommand(`cd ${repoPath} && git checkout ${commitSha} 2>&1`);

          // Fetch file contents from GitHub
          sendMessage('chat', { 
            role: 'system', 
            content: '📥 Загрузка содержимого файлов из GitHub...' 
          });
          await saveMessage('system', '📥 Загрузка содержимого файлов из GitHub...');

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

          // Prepare AI context
          const filesContext = Object.entries(fileContents)
            .map(([filename, content]) => `File: ${filename}\n\`\`\`python\n${content}\n\`\`\``)
            .join('\n\n');

          const startupCommandsContext = startupCommands.length > 0
            ? `\n\nПользователь предлагает следующие команды запуска:\n${startupCommands.map(cmd => `- ${cmd}`).join('\n')}\n\nТы можешь использовать эти команды или свои собственные, в зависимости от того, что будет работать лучше.`
            : '';

          const taskContext = taskTitle 
            ? `\n\nНазвание задачи: ${taskTitle}${taskDescription ? `\nОписание задачи: ${taskDescription}` : ''}\n`
            : '';

          const systemPrompt = `Ты опытный DevOps инженер и тестировщик Python кода. Твоя задача:

1. Проанализировать измененные файлы Python проекта
2. Написать comprehensive pytest тесты для всех функций
3. Установить необходимые зависимости
4. Запустить тесты
5. Проанализировать результаты и исправить проблемы если они есть
6. Продолжать выполнять команды пока все тесты не пройдут успешно

Репозиторий уже склонирован и готов к работе.
Рабочая директория: ${repoPath}
Репозиторий: ${repo}
Ветка: ${branch}${taskContext}

Измененные файлы:
${filesContext}${startupCommandsContext}

Используй команду execute_command для выполнения любых Ubuntu 24.04 команд на сервере.
Ты можешь выполнять неограниченное количество команд.
Когда все тесты пройдут успешно, вызови команду complete_testing с результатами.`;

          sendMessage('chat', { 
            role: 'assistant', 
            content: '🤖 GPT-5 начинает анализ и тестирование...' 
          });
          await saveMessage('assistant', '🤖 GPT-5 начинает анализ и тестирование...');

          // AI conversation loop
          const conversationHistory: ChatMessage[] = [
            { role: 'system', content: systemPrompt }
          ];

          let continueLoop = true;
          let loopCount = 0;
          const maxLoops = 50; // Safety limit

          while (continueLoop && loopCount < maxLoops) {
            loopCount++;
            console.log(`AI Loop iteration: ${loopCount}`);

            const aiResponse = await fetch('https://api.openai.com/v1/chat/completions', {
              method: 'POST',
              headers: {
                'Authorization': `Bearer ${OPENAI_API_KEY}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                model: 'gpt-5-2025-08-07',
                messages: conversationHistory,
                max_completion_tokens: 4000,
                tools: [
                  {
                    type: 'function',
                    function: {
                      name: 'execute_command',
                      description: 'Execute a Ubuntu 24.04 shell command on the server. Use this to install packages, create files, run tests, etc.',
                      parameters: {
                        type: 'object',
                        properties: {
                          command: {
                            type: 'string',
                            description: 'The shell command to execute'
                          },
                          reason: {
                            type: 'string',
                            description: 'Brief explanation of what this command does'
                          }
                        },
                        required: ['command', 'reason']
                      }
                    }
                  },
                  {
                    type: 'function',
                    function: {
                      name: 'complete_testing',
                      description: 'Call this when all tests pass successfully and testing is complete',
                      parameters: {
                        type: 'object',
                        properties: {
                          summary: {
                            type: 'string',
                            description: 'Summary of testing results'
                          },
                          tests_passed: {
                            type: 'boolean',
                            description: 'Whether all tests passed'
                          }
                        },
                        required: ['summary', 'tests_passed']
                      }
                    }
                  }
                ],
                tool_choice: 'auto'
              }),
            });

            if (!aiResponse.ok) {
              throw new Error(`AI API error: ${aiResponse.statusText}`);
            }

            const aiData = await aiResponse.json();
            const message = aiData.choices[0].message;

            // Add assistant message to history
            conversationHistory.push(message);

            // Display AI thinking
            if (message.content) {
              sendMessage('chat', { 
                role: 'assistant', 
                content: message.content 
              });
              await saveMessage('assistant', message.content);
            }

            // Handle tool calls
            if (message.tool_calls && message.tool_calls.length > 0) {
              for (const toolCall of message.tool_calls) {
                const functionName = toolCall.function.name;
                const functionArgs = JSON.parse(toolCall.function.arguments);

                if (functionName === 'execute_command') {
                  const { command, reason } = functionArgs;
                  
                  const cmdMsg = `💡 ${reason}\n🔧 Выполняю: \`${command}\``;
                  sendMessage('chat', { 
                    role: 'assistant', 
                    content: cmdMsg
                  });
                  await saveMessage('assistant', cmdMsg);

                  try {
                    const output = await execSSHCommand(`cd ${repoPath} && ${command} 2>&1`);
                    const displayOutput = output.length > 2000 
                      ? output.substring(0, 2000) + '\n... (вывод обрезан)'
                      : output;

                    const resultMsg = `📤 Результат команды:\n\`\`\`\n${displayOutput}\n\`\`\``;
                    sendMessage('chat', { 
                      role: 'tool', 
                      content: resultMsg
                    });
                    await saveMessage('tool', resultMsg);

                    // Add tool result to conversation
                    conversationHistory.push({
                      role: 'tool',
                      tool_call_id: toolCall.id,
                      name: functionName,
                      content: output
                    });

                  } catch (error) {
                    const errorMsg = `Error executing command: ${error instanceof Error ? error.message : String(error)}`;
                    
                    sendMessage('chat', { 
                      role: 'tool', 
                      content: `❌ Ошибка: ${errorMsg}` 
                    });

                    conversationHistory.push({
                      role: 'tool',
                      tool_call_id: toolCall.id,
                      name: functionName,
                      content: errorMsg
                    });
                  }

                } else if (functionName === 'complete_testing') {
                  const { summary, tests_passed } = functionArgs;
                  
                  const completeMsg = `✅ Тестирование завершено!\n\n${summary}`;
                  sendMessage('chat', { 
                    role: 'assistant', 
                    content: completeMsg
                  });
                  await saveMessage('assistant', completeMsg);

                  conversationHistory.push({
                    role: 'tool',
                    tool_call_id: toolCall.id,
                    name: functionName,
                    content: JSON.stringify({ summary, tests_passed })
                  });

                  // Finalize run with results
                  await finalizeRun({ status: 'completed', tests_passed, total_commands: loopCount, summary, sendEvent: true });

                  continueLoop = false;
                  break;
                }
              }
            } else {
              // No tool calls, AI is done or stuck
              if (loopCount >= maxLoops) {
                sendMessage('chat', { 
                  role: 'system', 
                  content: '⚠️ Достигнут лимит итераций' 
                });
              }
              continueLoop = false;
            }
          }

          // Ensure run is finalized if AI didn't call complete_testing
          if (!finalized) {
            const summary = loopCount >= maxLoops 
              ? 'Тестирование прервано: достигнут лимит итераций'
              : 'Тестирование завершено без явного результата';
            await finalizeRun({ status: 'completed', tests_passed: false, total_commands: loopCount, summary, sendEvent: true });
          }

          // Cleanup
          sendMessage('chat', { 
            role: 'system', 
            content: '🧹 Очистка рабочей директории...' 
          });
          await saveMessage('system', '🧹 Очистка рабочей директории...');
          await execSSHCommand(`rm -rf ${workspace}`);

          sshClient.end();
          controller.close();

        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : String(error);
          sendMessage('error', { message: errorMessage });
          
          // Update run as failed
          await finalizeRun({ status: 'failed', summary: errorMessage, sendEvent: false });
          
          try {
            await execSSHCommand(`rm -rf ${workspace}`);
          } catch {}
          
          sshClient.end();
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
