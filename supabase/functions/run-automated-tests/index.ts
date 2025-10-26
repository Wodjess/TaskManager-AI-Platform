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
  fullContext?: boolean;
  resumeRunId?: string | null;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { repo, branch, commitSha, changedFiles, startupCommands, taskId, taskTitle, taskDescription, fullContext, resumeRunId }: TestRequest = await req.json();

    const SSH_HOST = Deno.env.get('SSH_HOST');
    const SSH_USER = Deno.env.get('SSH_USER');
    const SSH_PASSWORD = Deno.env.get('SSH_PASSWORD');
    const OPENAI_API_KEY = Deno.env.get('OPENAI_KEY');
    const LOVABLE_API_KEY = Deno.env.get('LOVABLE_API_KEY');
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

    const USE_LOVABLE = !!LOVABLE_API_KEY;

    if (!USE_LOVABLE && !OPENAI_API_KEY) {
      throw new Error('AI key not configured');
    }

    console.log(`Starting automated testing for ${repo}:${branch}`);

    // Track current run for shutdown cleanup
    let currentRunId: string | null = null;
    
    // Handle function shutdown to mark run as interrupted (not completed)
    addEventListener('beforeunload', async () => {
      if (currentRunId) {
        console.log('Function shutting down, marking run as interrupted:', currentRunId);
        try {
          await supabase
            .from('test_runs')
            .update({
              status: 'failed',
              tests_passed: false,
              summary: '⚠️ Выполнение прервано рестартом функции. Запустите снова — run продолжится автоматически с сохранённого контекста.'
            })
            .eq('id', currentRunId);
        } catch (e) {
          console.error('Failed to mark run as interrupted on shutdown:', e);
        }
      }
    });

    // Create SSH client once with auto-reconnect support
    const createSSHClient = () => {
      const client = new Client();
      const handleDisconnect = (event: string, error?: Error) => {
        sshConnected = false;
        sshConnecting = null;
        if (error) {
          console.error(`SSH client ${event}:`, error);
        } else {
          console.log(`SSH client ${event}`);
        }
      };

      client.on('close', () => handleDisconnect('close'));
      client.on('end', () => handleDisconnect('end'));
      client.on('error', (err: Error) => handleDisconnect('error', err));

      return client;
    };

    let sshClient = createSSHClient();
    let sshConnected = false;
    let sshConnecting: Promise<void> | null = null;
    const sshConfig = {
      host: SSH_HOST,
      port: 22,
      username: SSH_USER,
      password: SSH_PASSWORD,
      keepaliveInterval: 5000,
      keepaliveCountMax: 86400,
    } as const;

    const resetSSHClient = () => {
      try {
        sshClient.end();
      } catch (_) {}
      sshClient = createSSHClient();
      sshConnected = false;
      sshConnecting = null;
    };

    const disposeSSHClient = () => {
      try {
        sshClient.end();
      } catch (_) {}
      sshConnected = false;
      sshConnecting = null;
    };

    const connectSSH = async (force = false) => {
      if (sshConnected && !force) return;
      if (sshConnecting) {
        return sshConnecting;
      }

      sshConnecting = new Promise<void>((resolve, reject) => {
        const client = sshClient;

        const handleReady = () => {
          sshConnected = true;
          sshConnecting = null;
          client.removeListener('error', handleError);
          resolve();
        };

        const handleError = (err: Error) => {
          sshConnected = false;
          sshConnecting = null;
          client.removeListener('ready', handleReady);
          resetSSHClient();
          reject(err);
        };

        client.once('ready', handleReady);
        client.once('error', handleError);

        try {
          client.connect({ ...sshConfig, readyTimeout: 30000 });
        } catch (err) {
          client.removeListener('ready', handleReady);
          client.removeListener('error', handleError);
          resetSSHClient();
          sshConnecting = null;
          reject(err as Error);
        }
      });

      return sshConnecting;
    };

    const workspaceId = `test_${Date.now()}`;
    const workspace = `/tmp/${workspaceId}`;

    // Helper to execute SSH commands with UTF-8 env
    const execSSHCommand = async (command: string): Promise<string> => {
      const runCommand = () => new Promise<string>((resolve, reject) => {
        const client = sshClient;
        client.exec(command, { env: { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' } }, (err: Error | undefined, stream: any) => {
          if (err) {
            reject(err);
            return;
          }

          let output = '';
          let errorOutput = '';
          let commandTimedOut = false;

          const COMMAND_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutes per command
          const timeoutId = setTimeout(() => {
            commandTimedOut = true;
            try {
              if (typeof stream.close === 'function') {
                stream.close();
              } else if (typeof stream.destroy === 'function') {
                stream.destroy();
              }
            } catch (_) {}
          }, COMMAND_TIMEOUT_MS);

          stream.on('data', (data: Buffer) => {
            output += data.toString('utf8');
          });

          stream.stderr.on('data', (data: Buffer) => {
            errorOutput += data.toString('utf8');
          });

          stream.on('close', (code: number) => {
            clearTimeout(timeoutId);
            if (commandTimedOut) {
              reject(new Error(`Command timed out after ${COMMAND_TIMEOUT_MS / 60000} minutes`));
              return;
            }
            const fullOutput = output + (errorOutput ? '\n[STDERR]\n' + errorOutput : '');
            resolve(fullOutput || `Command executed with exit code ${code}`);
          });

          stream.on('error', (streamErr: Error) => {
            clearTimeout(timeoutId);
            reject(streamErr);
          });
        });
      });

      let attempts = 0;
      const maxAttempts = 3;

      while (attempts < maxAttempts) {
        attempts++;
        try {
          if (!sshConnected) {
            await connectSSH(attempts > 1);
          }
          return await runCommand();
        } catch (err) {
          sshConnected = false;
          const errorMessage = err instanceof Error ? err.message : String(err);
          const isRecoverable = /ECONNRESET|ENOTCONN|EPIPE|Not connected|Socket closed/i.test(errorMessage);
          if (isRecoverable) {
            console.warn(`SSH command attempt ${attempts} failed (${errorMessage}). Reconnecting...`);
            resetSSHClient();
          }
          if (attempts >= maxAttempts) {
            throw err;
          }
          await new Promise((resolve) => setTimeout(resolve, 750));
        }
      }

      throw new Error('Failed to execute SSH command');
    };

    // Connect SSH
    await connectSSH();

    // Create streaming response
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const sendMessage = (type: string, data: any) => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type, ...data })}\n\n`));
        };

        // Heartbeat to keep SSE alive during long operations
        let heartbeatId: number | undefined;
        const startHeartbeat = () => {
          heartbeatId = setInterval(() => {
            try {
              controller.enqueue(encoder.encode(`event: heartbeat\ndata: {\"t\": ${Date.now()} }\n\n`));
            } catch (_) {
              // ignore
            }
          }, 5000) as unknown as number;
        };
        const stopHeartbeat = () => {
          if (heartbeatId !== undefined) {
            clearInterval(heartbeatId as unknown as number);
            heartbeatId = undefined;
          }
        };

          let runId: string | null = null;
          let finalized = false;
          let isResuming = false;

        // start keepalive
        startHeartbeat();

        try {
          // Try to resume if resumeRunId provided
          if (resumeRunId) {
            const { data: existingRun } = await supabase
              .from('test_runs')
              .select('*')
              .eq('id', resumeRunId)
              .eq('user_id', user.id)
              .single();

            if (existingRun && existingRun.status === 'failed' && !existingRun.tests_passed) {
              runId = existingRun.id;
              isResuming = true;
              console.log('Resuming run:', runId);
              
              // Update status to running
              await supabase
                .from('test_runs')
                .update({ status: 'running' })
                .eq('id', runId);
            }
          }

          // If not resuming, check for last interrupted run for same task/commit
          if (!runId && taskId) {
            const { data: lastRun } = await supabase
              .from('test_runs')
              .select('*')
              .eq('user_id', user.id)
              .eq('task_id', taskId)
              .eq('commit_sha', commitSha)
              .eq('status', 'failed')
              .is('tests_passed', false)
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle();

            if (lastRun && lastRun.summary?.includes('прервано')) {
              runId = lastRun.id;
              isResuming = true;
              console.log('Auto-resuming interrupted run:', runId);
              
              await supabase
                .from('test_runs')
                .update({ status: 'running' })
                .eq('id', runId);
            }
          }

          // Create new run if not resuming
          if (!runId) {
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
          }

          currentRunId = runId; // Track for shutdown handler
          sendMessage('run_started', { run_id: runId, is_resuming: isResuming });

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

          // If resuming, load previous conversation history
          if (isResuming && runId) {
            sendMessage('chat', { 
              role: 'system', 
              content: '🔄 Возобновление прерванного тестирования...' 
            });
          }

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

          // Load custom prompt from database
          let baseSystemPrompt = `Ты опытный DevOps инженер и QA Python кода. Твоя задача написать pytest которые протестируют код и запустить их на сервере Ubuntu 24.04 к которому у тебя будет доступ. Важно смотреть все файлы не целиком, а по частям, чтобы избежать засорение консоли, потому что это может привести к плохим последствиям.

ФОРМАТ ОТВЕТА:
Ты должен отвечать в следующем формате:

Для выполнения команды:
COMMAND: <команда>
REASON: <объяснение зачем эта команда>

Для завершения тестирования:
COMPLETE
SUMMARY: <детальное итоговое резюме>
TESTS_PASSED: true/false

ВАЖНО ПРО ЗАВЕРШЕНИЕ:
- Ты можешь завершить тестирование ТОЛЬКО ЕСЛИ НАПИСАЛ PYTEST и у тебя есть вердикт по коду, который ты должен вынести, как опытный QA
ВАЖНО ПРО SUMMARY:
Когда завершаешь тестирование, напиши МАКСИМАЛЬНО ПОДРОБНОЕ резюме (не менее 500 слов), которое должно включать:
- Полное описание всех выполненных шагов и команд
- Детальный анализ кода который был протестирован
- Список всех созданных тестов с объяснением что они проверяют
- Описание всех найденных и исправленных проблем
- Результаты финального запуска тестов с цифрами и метриками
- Рекомендации по дальнейшему улучшению кода и тестов
- Общая оценка качества кода и покрытия тестами

Можешь выполнить только ОДНУ команду или ОДНО завершение за раз.`;

          try {
            const { data: customPrompt } = await supabase
              .from('test_prompts')
              .select('system_prompt')
              .eq('user_id', user.id)
              .eq('is_active', true)
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle();

            if (customPrompt?.system_prompt) {
              baseSystemPrompt = customPrompt.system_prompt;
              console.log('Using custom prompt from database');
            } else {
              console.log('Using default prompt');
            }
          } catch (error) {
            console.error('Error loading custom prompt, using default:', error);
          }

          // Prepare AI context (full or truncated based on fullContext flag)
          const maxFileSize = fullContext ? 500000 : 20000; // 500k vs 20k chars
          const filesContext = Object.entries(fileContents)
            .map(([filename, content]) => {
              let body = content as string;
              if (typeof content === 'string' && content.length > maxFileSize) {
                const head = content.slice(0, Math.floor(maxFileSize * 0.6));
                const tail = content.slice(-Math.floor(maxFileSize * 0.3));
                const omitted = content.length - (head.length + tail.length);
                body = `${head}\n\n...TRUNCATED (${omitted} chars omitted)...\n\n${tail}`;
              }
              return `File: ${filename}\n\`\`\`python\n${body}\n\`\`\``;
            })
            .join('\n\n');

          if (fullContext) {
            sendMessage('chat', { 
              role: 'system', 
              content: '📝 Режим полного контекста активирован — файлы не обрезаются' 
            });
            await saveMessage('system', '📝 Режим полного контекста активирован — файлы не обрезаются');
          }

          const startupCommandsContext = startupCommands.length > 0
            ? `\n\n⚠️ ВАЖНО - Рекомендации от пользователя:\n${startupCommands.map(cmd => `- ${cmd}`).join('\n')}\n\nОБЯЗАТЕЛЬНО учитывай эти рекомендации при написании и запуске тестов. Пользователь знает специфику проекта.`
            : '';

          const taskContext = taskTitle 
            ? `\n\nНазвание задачи: ${taskTitle}${taskDescription ? `\nОписание задачи: ${taskDescription}` : ''}\n`
            : '';

          const operationalConstraints = `
          
Ограничения выполнения:
- Приоритет: как можно быстрее напиши и запусти pytest по измененным файлам.
- Минимизируй разведку окружения, максимум 1-2 простых команды перед написанием тестов.
- Если требования неясны — всё равно пиши базовые тесты по сигнатурам и очевидной логике.
- Отдавай короткие команды; избегай долгих операций и лишних установок пакетов.`;

          const systemPrompt = `${baseSystemPrompt}${operationalConstraints}

Репозиторий уже склонирован и готов к работе.
Рабочая директория: ${repoPath}
Репозиторий: ${repo}
Ветка: ${branch}${taskContext}${startupCommandsContext}

Измененные файлы:
${filesContext}`;

          sendMessage('chat', { 
            role: 'assistant', 
            content: '🤖 GPT-5 Codex начинает анализ и тестирование...' 
          });
          await saveMessage('assistant', '🤖 GPT-5 Codex начинает анализ и тестирование...');

          // AI conversation loop with gpt-5-codex
          const conversationHistory: string[] = [];
          const MAX_HISTORY_ITEMS = 24;
          const truncateForMemory = (text: string, limit = 4000) => {
            if (text.length <= limit) return text;
            return `${text.slice(0, Math.floor(limit * 0.7))}\n... [output truncated] ...\n${text.slice(-Math.floor(limit * 0.2))}`;
          };
          const pushToHistory = (entry: string) => {
            conversationHistory.push(entry);
            if (conversationHistory.length > MAX_HISTORY_ITEMS) {
              conversationHistory.splice(0, conversationHistory.length - MAX_HISTORY_ITEMS);
            }
          };

          // If resuming, load previous messages into conversation history
          if (isResuming && runId) {
            const { data: previousMessages } = await supabase
              .from('test_run_messages')
              .select('*')
              .eq('run_id', runId)
              .order('created_at', { ascending: true });

            if (previousMessages && previousMessages.length > 0) {
              for (const msg of previousMessages) {
                if (msg.role === 'assistant') {
                  pushToHistory(`AI: ${truncateForMemory(msg.content)}`);
                } else if (msg.role === 'system' && msg.content.includes('Результат команды:')) {
                  pushToHistory(`SYSTEM: ${truncateForMemory(msg.content)}`);
                }
              }
              sendMessage('chat', { 
                role: 'system', 
                content: `✅ Восстановлено ${conversationHistory.length} сообщений из предыдущего прогона` 
              });
              await saveMessage('system', `✅ Восстановлено ${conversationHistory.length} сообщений из предыдущего прогона`);
            }
          }

          let continueLoop = true;
          let loopCount = 0;
          let lastIterTs = Date.now();
          let lastCommandTs = Date.now();
          let idleReminderIssued = false;
          let testsReminderIssued = false;
          let testsAttempted = false;
          const sessionStartTs = Date.now();
          while (continueLoop) {
            loopCount++;
            const nowTs = Date.now();
            const sincePrev = nowTs - lastIterTs;
            lastIterTs = nowTs;
            console.log(`AI Loop iteration: ${loopCount} (Δ ${sincePrev} ms)`);
            const idleDuration = Date.now() - lastCommandTs;
            if (!idleReminderIssued && idleDuration > 3 * 60 * 1000) {
              const reminder = '⏱️ Напоминание: держи SSH-сессию активной. Если нужно время на анализ — запусти короткую команду (например, `ls`) и возвращайся к написанию pytest.';
              sendMessage('chat', {
                role: 'system',
                content: reminder
              });
              await saveMessage('system', reminder);
              pushToHistory(`SYSTEM: ${truncateForMemory(reminder)}`);
              idleReminderIssued = true;
            }

            if (!testsAttempted && !testsReminderIssued) {
              const elapsedSinceStart = Date.now() - sessionStartTs;
              if (loopCount >= 6 || elapsedSinceStart > 5 * 60 * 1000) {
                const reminder = '🧪 Фокус: цель QA — написать и запустить pytest для проверки кода. Перейди к подготовке тестов и их запуску при первой возможности.';
                sendMessage('chat', {
                  role: 'system',
                  content: reminder
                });
                await saveMessage('system', reminder);
                pushToHistory(`SYSTEM: ${truncateForMemory(reminder)}`);
                testsReminderIssued = true;
              }
            }

            // Build conversation input
            const conversationInput = conversationHistory.length > 0
              ? conversationHistory.join('\n\n') + '\n\nПродолжай работу.'
              : 'Начни анализ и тестирование кода.';

            // AI call with auto-retry on timeout or high load
            let aiResponse: Response | null = null;
            let retryCount = 0;
            const maxRetries = 5;
            const retryTimeoutMs = 120000; // 2 minutes per attempt
            
            while (retryCount < maxRetries && !aiResponse) {
              try {
                const controller = new AbortController();
                const retryTimeout = setTimeout(() => controller.abort(), retryTimeoutMs);
                
                try {
                  if (USE_LOVABLE) {
                    aiResponse = await fetch('https://ai.gateway.lovable.dev/v1/chat/completions', {
                      method: 'POST',
                      headers: {
                        'Authorization': `Bearer ${LOVABLE_API_KEY}`,
                        'Content-Type': 'application/json',
                      },
                      body: JSON.stringify({
                        model: 'openai/gpt-5-mini',
                        messages: [
                          { role: 'system', content: systemPrompt },
                          { role: 'user', content: conversationInput }
                        ],
                        stream: false,
                        max_completion_tokens: 128000
                      }),
                      signal: controller.signal,
                    });
                  } else {
                    aiResponse = await fetch('https://api.openai.com/v1/responses', {
                      method: 'POST',
                      headers: {
                        'Authorization': `Bearer ${OPENAI_API_KEY}`,
                        'Content-Type': 'application/json',
                      },
                      body: JSON.stringify({
                        model: 'gpt-5-codex',
                        instructions: systemPrompt,
                        input: conversationInput,
                        max_output_tokens: 8000
                      }),
                      signal: controller.signal,
                    });
                  }
                } finally {
                  clearTimeout(retryTimeout);
                }
              } catch (err) {
                retryCount++;
                const isTimeout = err instanceof Error && (err.name === 'AbortError' || err.message.includes('abort'));
                console.log(`AI request ${isTimeout ? 'timeout' : 'error'} (attempt ${retryCount}/${maxRetries}):`, err);
                
                if (retryCount < maxRetries) {
                  sendMessage('chat', { 
                    role: 'system', 
                    content: `⚠️ AI ${isTimeout ? 'не ответил вовремя' : 'вернул ошибку'}, повторная попытка ${retryCount}/${maxRetries}...` 
                  });
                  await saveMessage('system', `⚠️ AI ${isTimeout ? 'не ответил вовремя' : 'вернул ошибку'}, повторная попытка ${retryCount}/${maxRetries}...`);
                  await new Promise(resolve => setTimeout(resolve, 2000)); // 2s delay between retries
                } else {
                  throw new Error(`AI не отвечает после ${maxRetries} попыток`);
                }
              }
            }
            
            if (!aiResponse) {
              throw new Error('Failed to get AI response after retries');
            }

            if (!aiResponse.ok) {
              const errorText = await aiResponse.text();
              console.error('AI API error:', errorText);
              throw new Error(`AI API error: ${aiResponse.statusText}`);
            }

            const aiData = await aiResponse.json();
            console.log('AI response:', JSON.stringify(aiData));

            // Parse response
            let responseText = '';
            try {
              if (USE_LOVABLE) {
                responseText = aiData?.choices?.[0]?.message?.content?.trim?.() || '';
              } else if (aiData.output && Array.isArray(aiData.output)) {
                const messageOutput = aiData.output.find((item: any) => item.type === 'message');
                if (messageOutput && messageOutput.content && Array.isArray(messageOutput.content)) {
                  const textContent = messageOutput.content.find((c: any) => c.type === 'output_text');
                  if (textContent && textContent.text) {
                    responseText = textContent.text.trim();
                  }
                }
              }
            } catch (e) {
              console.error('Failed to parse AI response:', e);
              throw new Error('Failed to parse AI response');
            }

            if (!responseText) {
              throw new Error('Empty response from AI');
            }

            console.log('Parsed AI response:', responseText);

            // Add AI response to conversation
            pushToHistory(`AI: ${truncateForMemory(responseText)}`);

            // Display AI message
            sendMessage('chat', { 
              role: 'assistant', 
              content: responseText
            });
            await saveMessage('assistant', responseText);

            // Parse commands from response
            if (responseText.includes('COMPLETE')) {
              // Extract summary and tests_passed
              const summaryMatch = responseText.match(/SUMMARY:\s*(.+?)(?=TESTS_PASSED:|$)/s);
              const testsPassedMatch = responseText.match(/TESTS_PASSED:\s*(true|false)/i);
              
              const summary = summaryMatch ? summaryMatch[1].trim() : 'Тестирование завершено';
              const tests_passed = testsPassedMatch ? testsPassedMatch[1].toLowerCase() === 'true' : false;

              const completeMsg = `✅ Тестирование завершено!\n\n${summary}`;
              sendMessage('chat', { 
                role: 'system', 
                content: completeMsg
              });
              await saveMessage('system', completeMsg);

              // Finalize run with results
              await finalizeRun({ status: 'completed', tests_passed, total_commands: loopCount, summary, sendEvent: true });

              continueLoop = false;
              break;

            } else if (responseText.includes('COMMAND:')) {
              // Extract command and reason
              const commandMatch = responseText.match(/COMMAND:\s*(.+?)(?=\nREASON:|$)/s);
              const reasonMatch = responseText.match(/REASON:\s*(.+?)$/s);

              const command = commandMatch ? commandMatch[1].trim() : '';
              const reason = reasonMatch ? reasonMatch[1].trim() : 'Executing command';

              if (!command) {
                const errorMsg = 'AI provided invalid command format';
                sendMessage('chat', { 
                  role: 'system', 
                  content: `❌ Ошибка: ${errorMsg}` 
                });
                pushToHistory(`SYSTEM: ${truncateForMemory(errorMsg)}`);
                continue;
              }

              const cmdMsg = `🔧 Выполняю команду:\n\`\`\`bash\n${command}\n\`\`\`\n💭 ${reason}`;
              sendMessage('chat', { 
                role: 'system', 
                content: cmdMsg
              });
              await saveMessage('system', cmdMsg);

              try {
                const output = await execSSHCommand(`cd ${repoPath} && ${command} 2>&1`);
                const displayOutput = output.length > 2000 
                  ? output.substring(0, 2000) + '\n... (вывод обрезан)'
                  : output;

                const resultMsg = `📤 Результат команды:\n\`\`\`\n${displayOutput}\n\`\`\``;
                sendMessage('chat', { 
                  role: 'system', 
                  content: resultMsg
                });
                await saveMessage('system', resultMsg);

                // Add command result to conversation
                pushToHistory(`SYSTEM: Command executed successfully.\nOutput:\n${truncateForMemory(output)}`);
                lastCommandTs = Date.now();
                idleReminderIssued = false;
                if (command.includes('pytest')) {
                  testsAttempted = true;
                }

              } catch (error) {
                const errorMsg = `Error executing command: ${error instanceof Error ? error.message : String(error)}`;

                sendMessage('chat', {
                  role: 'system',
                  content: `❌ Ошибка: ${errorMsg}`
                });
                await saveMessage('system', `❌ Ошибка: ${errorMsg}`);

                pushToHistory(`SYSTEM: Command failed.\nError: ${truncateForMemory(errorMsg)}`);
                lastCommandTs = Date.now();
                idleReminderIssued = false;
              }
            } else {
              // AI is thinking/explaining, continue loop
              pushToHistory('AI is analyzing...');
            }
          }

          // Ensure run is finalized if AI didn't call complete_testing
          if (!finalized) {
            const summary = 'Тестирование завершено без явного результата';
            await finalizeRun({ status: 'completed', tests_passed: false, total_commands: loopCount, summary, sendEvent: true });
          }

          // Cleanup
          sendMessage('chat', { 
            role: 'system', 
            content: '🧹 Очистка рабочей директории...' 
          });
          await saveMessage('system', '🧹 Очистка рабочей директории...');
          await execSSHCommand(`rm -rf ${workspace}`);

          disposeSSHClient();
          stopHeartbeat();
          controller.close();

        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : String(error);
          sendMessage('error', { message: errorMessage });
          
          // Update run as failed
          await finalizeRun({ status: 'failed', summary: errorMessage, sendEvent: false });
          
          try {
            await execSSHCommand(`rm -rf ${workspace}`);
          } catch {}
          
          disposeSSHClient();
          stopHeartbeat();
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        ...corsHeaders,
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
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
