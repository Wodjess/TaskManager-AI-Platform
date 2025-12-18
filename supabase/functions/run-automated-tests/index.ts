import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { Client } from "npm:ssh2@1.15.0";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getWorkspaceContextFromToken, fetchFileContent } from "../_shared/workspace-utils.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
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
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const {
      repo,
      branch,
      commitSha,
      changedFiles,
      startupCommands,
      taskId,
      taskTitle,
      taskDescription,
      fullContext,
    }: TestRequest = await req.json();

    // SSH credentials remain global (shared infrastructure)
    const SSH_HOST = Deno.env.get("SSH_HOST");
    const SSH_USER = Deno.env.get("SSH_USER");
    const SSH_PASSWORD = Deno.env.get("SSH_PASSWORD");
    const LOVABLE_API_KEY = Deno.env.get("LOVABLE_API_KEY");
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const authHeader = req.headers.get("Authorization") ?? "";
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      global: { headers: { Authorization: authHeader } },
    });

    const {
      data: { user },
    } = await supabase.auth.getUser(authHeader.replace("Bearer ", ""));
    if (!user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Get workspace context from user token
    const token = authHeader.replace("Bearer ", "");
    const workspaceContext = await getWorkspaceContextFromToken(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, token);
    
    // Get secrets from workspace or fallback to global env
    let OPENAI_API_KEY = Deno.env.get("OPENAI_KEY");
    let GITLAB_TOKEN = Deno.env.get("GITLAB_TOKEN");
    let GITLAB_URL = Deno.env.get("GITLAB_URL") || "https://git.swifttask.ru";
    let GITHUB_TOKEN = Deno.env.get("GITHUB_TOKEN");
    
    if (workspaceContext?.secrets) {
      OPENAI_API_KEY = workspaceContext.secrets.OPENAI_KEY || OPENAI_API_KEY;
      GITLAB_TOKEN = workspaceContext.secrets.GITLAB_TOKEN || GITLAB_TOKEN;
      GITLAB_URL = workspaceContext.secrets.GITLAB_URL || GITLAB_URL;
      GITHUB_TOKEN = workspaceContext.secrets.GITHUB_TOKEN || GITHUB_TOKEN;
    }

    if (!SSH_HOST || !SSH_USER || !SSH_PASSWORD) {
      throw new Error("SSH credentials not configured");
    }

    const USE_LOVABLE = !!LOVABLE_API_KEY;

    if (!USE_LOVABLE && !OPENAI_API_KEY) {
      throw new Error("AI key not configured");
    }

    // Determine git provider
    const gitProvider = workspaceContext?.gitProvider;
    const isGitLab = gitProvider?.type === 'gitlab' || (!gitProvider && !!GITLAB_TOKEN);

    console.log(`Starting automated testing for ${repo}:${branch} using ${isGitLab ? 'GitLab' : 'GitHub'}`);

    // Track current run for shutdown cleanup
    let currentRunId: string | null = null;

    // Create SSH client once
    const sshClient = new Client();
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

    const connectSSH = async () => {
      if (sshConnected) return;
      if (sshConnecting) {
        return sshConnecting;
      }

      sshConnecting = new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          sshClient.removeListener("ready", handleReady);
          sshClient.removeListener("error", handleError);
        };

        const handleReady = () => {
          sshConnected = true;
          sshConnecting = null;
          cleanup();
          resolve();
        };

        const handleError = (err: Error) => {
          sshConnected = false;
          sshConnecting = null;
          cleanup();
          reject(err);
        };

        sshClient.on("ready", handleReady);
        sshClient.on("error", handleError);

        try {
          sshClient.connect({ ...sshConfig });
        } catch (err) {
          cleanup();
          sshConnecting = null;
          reject(err as Error);
        }
      });

      return sshConnecting;
    };

    sshClient.on("close", () => {
      sshConnected = false;
    });

    sshClient.on("end", () => {
      sshConnected = false;
    });

    sshClient.on("error", () => {
      sshConnected = false;
    });

    const workspaceId = `test_${Date.now()}`;
    const workspace = `/tmp/${workspaceId}`;

    // Helper to execute SSH commands with UTF-8 env
    const execSSHCommand = async (command: string): Promise<string> => {
      const runCommand = () =>
        new Promise<string>((resolve, reject) => {
          sshClient.exec(
            command,
            { env: { LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8" } },
            (err: Error | undefined, stream: any) => {
              if (err) {
                reject(err);
                return;
              }

              let output = "";
              let errorOutput = "";

              stream.on("data", (data: Buffer) => {
                output += data.toString("utf8");
              });

              stream.stderr.on("data", (data: Buffer) => {
                errorOutput += data.toString("utf8");
              });

              stream.on("close", (code: number) => {
                const fullOutput = output + (errorOutput ? "\n[STDERR]\n" + errorOutput : "");
                resolve(fullOutput || `Command executed with exit code ${code}`);
              });
            },
          );
        });

      let attempts = 0;
      const maxAttempts = 2;
      while (attempts < maxAttempts) {
        attempts++;
        try {
          if (!sshConnected) {
            await connectSSH();
          }
          return await runCommand();
        } catch (err) {
          sshConnected = false;
          if (attempts >= maxAttempts) {
            throw err;
          }
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
      throw new Error("Failed to execute SSH command");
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

        // Keep-alive to prevent platform from killing the function
        let keepAliveId: number | undefined;
        let keepAliveStopped = false;
        const startKeepAlive = () => {
          keepAliveId = setInterval(() => {
            if (keepAliveStopped) return;
            try {
              controller.enqueue(encoder.encode(`:keepalive ${Date.now()}\n\n`));
            } catch (e) {
              stopKeepAlive();
            }
          }, 20000) as unknown as number;
        };
        const stopKeepAlive = () => {
          keepAliveStopped = true;
          if (keepAliveId !== undefined) {
            clearInterval(keepAliveId as unknown as number);
            keepAliveId = undefined;
          }
        };

        let runId: string | null = null;
        let finalized = false;

        startKeepAlive();

        try {
          // Create new run
          const { data: testRun, error: runError } = await supabase
            .from("test_runs")
            .insert({
              user_id: user.id,
              task_id: taskId,
              repo,
              branch,
              commit_sha: commitSha,
              startup_commands: startupCommands,
              changed_files: changedFiles,
              status: "running",
            })
            .select()
            .single();

          if (runError) throw runError;
          runId = testRun.id;

          currentRunId = runId;
          sendMessage("run_started", { run_id: runId });
          const saveMessage = async (role: string, content: string) => {
            if (runId) {
              await supabase.from("test_run_messages").insert({
                run_id: runId,
                user_id: user.id,
                role,
                content,
              });
            }
          };

          const finalizeRun = async (opts: {
            status: "completed" | "failed";
            tests_passed?: boolean;
            total_commands?: number;
            summary?: string;
            sendEvent?: boolean;
          }) => {
            if (!runId) return;
            await supabase
              .from("test_runs")
              .update({
                status: opts.status,
                tests_passed: typeof opts.tests_passed === "boolean" ? opts.tests_passed : null,
                total_commands: typeof opts.total_commands === "number" ? opts.total_commands : null,
                summary: opts.summary ?? null,
                ended_at: new Date().toISOString(),
              })
              .eq("id", runId);

            finalized = true;
            currentRunId = null;
            if (opts.sendEvent) {
              sendMessage("complete", {
                summary: opts.summary ?? "",
                tests_passed: !!opts.tests_passed,
                total_commands: opts.total_commands ?? 0,
              });
            }
          };

          sendMessage("chat", {
            role: "system",
            content: "🔧 Подключение к серверу установлено",
          });
          await saveMessage("system", "🔧 Подключение к серверу установлено");

          // Setup workspace and repo directory
          sendMessage("chat", {
            role: "system",
            content: `📁 Создание рабочей директории: ${workspace}`,
          });
          await saveMessage("system", `📁 Создание рабочей директории: ${workspace}`);
          const repoPath = `${workspace}/repo`;
          await execSSHCommand(`mkdir -p ${repoPath}`);

          // Clone repository
          const providerName = isGitLab ? 'GitLab' : 'GitHub';
          sendMessage("chat", {
            role: "system",
            content: `🔄 Клонирование репозитория ${repo} из ${providerName}...`,
          });

          let cloneUrl: string;
          if (isGitLab) {
            const gitlabHost = GITLAB_URL.replace('https://', '').replace('http://', '');
            cloneUrl = GITLAB_TOKEN
              ? `https://oauth2:${GITLAB_TOKEN}@${gitlabHost}/${repo}.git`
              : `${GITLAB_URL}/${repo}.git`;
          } else {
            cloneUrl = GITHUB_TOKEN
              ? `https://${GITHUB_TOKEN}@github.com/${repo}.git`
              : `https://github.com/${repo}.git`;
          }

          await execSSHCommand(`git clone -b ${branch} ${cloneUrl} ${repoPath} 2>&1`);

          // Ensure correct branch and commit are checked out
          sendMessage("chat", {
            role: "system",
            content: `🔁 Переключение на ветку ${branch} и коммит ${commitSha}...`,
          });
          await execSSHCommand(`cd ${repoPath} && git fetch origin ${branch} 2>&1`);
          await execSSHCommand(`cd ${repoPath} && git checkout ${commitSha} 2>&1`);

          // Fetch file contents using workspace-utils or direct API
          sendMessage("chat", {
            role: "system",
            content: `📥 Загрузка содержимого файлов из ${providerName}...`,
          });
          await saveMessage("system", `📥 Загрузка содержимого файлов из ${providerName}...`);

          const fileContents: Record<string, string> = {};
          
          if (gitProvider) {
            // Use workspace-utils for file content
            for (const file of changedFiles) {
              try {
                const content = await fetchFileContent(gitProvider, repo, file, branch);
                if (content) {
                  fileContents[file] = content;
                }
              } catch (error) {
                console.error(`Failed to fetch ${file}:`, error);
              }
            }
          } else {
            // Fallback to direct API calls
            const encodedRepo = encodeURIComponent(repo);
            for (const file of changedFiles) {
              try {
                let content: string | null = null;
                
                if (isGitLab && GITLAB_TOKEN) {
                  const encodedPath = encodeURIComponent(file);
                  const url = `${GITLAB_URL}/api/v4/projects/${encodedRepo}/repository/files/${encodedPath}?ref=${branch}`;
                  const response = await fetch(url, {
                    headers: {
                      "PRIVATE-TOKEN": GITLAB_TOKEN,
                      "Content-Type": "application/json",
                    },
                  });

                  if (response.ok) {
                    const data = await response.json();
                    if (data.content) {
                      // UTF-8 safe base64 decoding
                      try {
                        const binary = atob(data.content.replace(/\n/g, ''));
                        const bytes = new Uint8Array(binary.length);
                        for (let i = 0; i < binary.length; i++) {
                          bytes[i] = binary.charCodeAt(i);
                        }
                        content = new TextDecoder('utf-8').decode(bytes);
                      } catch (e) {
                        console.error(`Base64 decode error for ${file}:`, e);
                      }
                    }
                  }
                } else if (GITHUB_TOKEN) {
                  const url = `https://api.github.com/repos/${repo}/contents/${file}?ref=${branch}`;
                  const response = await fetch(url, {
                    headers: {
                      "Authorization": `Bearer ${GITHUB_TOKEN}`,
                      "Accept": "application/vnd.github.v3+json",
                    },
                  });

                  if (response.ok) {
                    const data = await response.json();
                    if (data.content) {
                      try {
                        const binary = atob(data.content.replace(/\n/g, ''));
                        const bytes = new Uint8Array(binary.length);
                        for (let i = 0; i < binary.length; i++) {
                          bytes[i] = binary.charCodeAt(i);
                        }
                        content = new TextDecoder('utf-8').decode(bytes);
                      } catch (e) {
                        console.error(`Base64 decode error for ${file}:`, e);
                      }
                    }
                  }
                }
                
                if (content) {
                  fileContents[file] = content;
                }
              } catch (error) {
                console.error(`Failed to fetch ${file}:`, error);
              }
            }
          }

          // Load custom prompt from database
          let baseSystemPrompt = `Ты опытный DevOps инженер и QA Python кода. Твоя задача написать pytest которые протестируют код и запустить их на сервере Ubuntu 24.04 к которому у тебя будет доступ.

КРИТИЧЕСКИ ВАЖНО - ПРАВИЛА КОМАНД:
1. НИКОГДА не используй heredoc (<<EOF, <<'PY' и т.д.) - это часто вызывает синтаксические ошибки
2. Создавай файлы через python -c с простым кодом
3. Разбивай сложные операции на несколько простых команд
4. Каждая команда должна быть короткой и понятной
5. Используй && для последовательности команд, но не более 3-4 команд подряд

ФОРМАТ ОТВЕТА:
Ты должен отвечать в следующем формате:

Для выполнения команды:
COMMAND: <команда>
REASON: <объяснение зачем эта команда>

Для завершения тестирования:
COMPLETE
SUMMARY: <детальное итоговое резюме>
TESTS_PASSED: true/false

ВАЖНЫЕ ОГРАНИЧЕНИЯ:
- Можешь выполнить только ОДНУ команду за раз
- Команда должна быть максимально простой
- НЕ используй сложные bash-конструкции с heredoc
- Создавай pytest файлы через echo или python -c
- Ты можешь завершить тестирование ТОЛЬКО ЕСЛИ НАПИСАЛ PYTEST и у тебя есть вердикт по коду

ПРИМЕРЫ ПРАВИЛЬНЫХ КОМАНД:
✅ python -c "with open('test.py', 'w') as f: f.write('import pytest\\ndef test_example(): assert True')"
✅ cd /tmp/repo && mkdir -p tests && ls -la
✅ pytest -v tests/test_file.py

ПРИМЕРЫ НЕПРАВИЛЬНЫХ КОМАНД:
❌ cat > test.py <<'EOF' ... (heredoc - ЗАПРЕЩЕНО!)
❌ bash -c "множество && команд && через && && и еще больше" (слишком сложно)

ВАЖНО ПРО SUMMARY:
Когда завершаешь тестирование, напиши МАКСИМАЛЬНО ПОДРОБНОЕ резюме (не менее 500 слов), которое должно включать:
- Полное описание всех выполненных шагов и команд
- Детальный анализ кода который был протестирован
- Список всех созданных тестов с объяснением что они проверяют
- Описание всех найденных и исправленных проблем
- Результаты финального запуска тестов с цифрами и метриками
- Рекомендации по дальнейшему улучшению кода и тестов
- Общая оценка качества кода и покрытия тестами`;

          try {
            const { data: customPrompt } = await supabase
              .from("test_prompts")
              .select("system_prompt")
              .eq("user_id", user.id)
              .eq("is_active", true)
              .order("created_at", { ascending: false })
              .limit(1)
              .maybeSingle();

            if (customPrompt?.system_prompt) {
              baseSystemPrompt = customPrompt.system_prompt;
              console.log("Using custom prompt from database");
            } else {
              console.log("Using default prompt");
            }
          } catch (error) {
            console.error("Error loading custom prompt, using default:", error);
          }

          // Prepare AI context (full or truncated based on fullContext flag)
          const maxFileSize = fullContext ? 500000 : 20000;
          const filesContext = Object.entries(fileContents)
            .map(([filename, content]) => {
              let body = content as string;
              if (typeof content === "string" && content.length > maxFileSize) {
                const head = content.slice(0, Math.floor(maxFileSize * 0.6));
                const tail = content.slice(-Math.floor(maxFileSize * 0.3));
                const omitted = content.length - (head.length + tail.length);
                body = `${head}\n\n...TRUNCATED (${omitted} chars omitted)...\n\n${tail}`;
              }
              return `File: ${filename}\n\`\`\`python\n${body}\n\`\`\``;
            })
            .join("\n\n");

          if (fullContext) {
            sendMessage("chat", {
              role: "system",
              content: "📝 Режим полного контекста активирован — файлы не обрезаются",
            });
            await saveMessage("system", "📝 Режим полного контекста активирован — файлы не обрезаются");
          }

          const startupCommandsContext =
            startupCommands.length > 0
              ? `\n\n⚠️ ВАЖНО - Рекомендации от пользователя:\n${startupCommands.map((cmd) => `- ${cmd}`).join("\n")}\n\nОБЯЗАТЕЛЬНО учитывай эти рекомендации при написании и запуске тестов. Пользователь знает специфику проекта.`
              : "";

          const taskContext = taskTitle
            ? `\n\nНазвание задачи: ${taskTitle}${taskDescription ? `\nОписание задачи: ${taskDescription}` : ""}\n`
            : "";

          const operationalConstraints = `
          
Ограничения выполнения:
- Приоритет: как можно быстрее напиши и запусти pytest по измененным файлам
- Используй ПРОСТЫЕ команды - одна операция за раз
- НЕ используй сложные bash конструкции или heredoc
- Создавай тестовые файлы через python -c или простой echo
- Если нужна сложная логика - разбей на несколько простых команд
- Минимизируй разведку окружения - максимум 1-2 команды перед написанием тестов`;

          const systemPrompt = `${baseSystemPrompt}${operationalConstraints}

Репозиторий уже склонирован и готов к работе.
Рабочая директория: ${repoPath}
Репозиторий: ${repo}
Ветка: ${branch}${taskContext}${startupCommandsContext}

Измененные файлы:
${filesContext}`;

          sendMessage("chat", {
            role: "assistant",
            content: "🤖 GPT-5 Codex начинает анализ и тестирование...",
          });
          await saveMessage("assistant", "🤖 GPT-5 Codex начинает анализ и тестирование...");

          // AI conversation loop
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
          
          let continueLoop = true;
          let loopCount = 0;
          let lastIterTs = Date.now();
          while (continueLoop) {
            loopCount++;
            const nowTs = Date.now();
            const sincePrev = nowTs - lastIterTs;
            lastIterTs = nowTs;
            console.log(`AI Loop iteration: ${loopCount} (Δ ${sincePrev} ms)`);
            
            const conversationInput =
              conversationHistory.length > 0
                ? conversationHistory.join("\n\n") + "\n\nПродолжай работу."
                : "Начни анализ и тестирование кода.";

            // AI call with auto-retry on timeout or high load
            let aiResponse: Response | null = null;
            let retryCount = 0;
            const maxRetries = 5;
            const retryTimeoutMs = 90000;

            while (retryCount < maxRetries && !aiResponse) {
              try {
                const controller = new AbortController();
                const retryTimeout = setTimeout(() => controller.abort(), retryTimeoutMs);

                try {
                  if (USE_LOVABLE) {
                    aiResponse = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
                      method: "POST",
                      headers: {
                        Authorization: `Bearer ${LOVABLE_API_KEY}`,
                        "Content-Type": "application/json",
                      },
                      body: JSON.stringify({
                        model: "openai/gpt-5-mini",
                        messages: [
                          { role: "system", content: systemPrompt },
                          { role: "user", content: conversationInput },
                        ],
                        stream: false,
                        max_completion_tokens: 8000,
                      }),
                      signal: controller.signal,
                    });
                  } else {
                    aiResponse = await fetch("https://api.openai.com/v1/responses", {
                      method: "POST",
                      headers: {
                        Authorization: `Bearer ${OPENAI_API_KEY}`,
                        "Content-Type": "application/json",
                      },
                      body: JSON.stringify({
                        model: "gpt-5-codex",
                        instructions: systemPrompt,
                        input: conversationInput,
                        max_output_tokens: 4000,
                      }),
                      signal: controller.signal,
                    });
                  }
                } finally {
                  clearTimeout(retryTimeout);
                }
              } catch (err) {
                retryCount++;
                const isTimeout = err instanceof Error && (err.name === "AbortError" || err.message.includes("abort"));
                console.log(
                  `AI request ${isTimeout ? "timeout" : "error"} (attempt ${retryCount}/${maxRetries}):`,
                  err,
                );

                if (retryCount < maxRetries) {
                  sendMessage("chat", {
                    role: "system",
                    content: `⚠️ AI ${isTimeout ? "не ответил вовремя" : "вернул ошибку"}, повторная попытка ${retryCount}/${maxRetries}...`,
                  });
                  await saveMessage(
                    "system",
                    `⚠️ AI ${isTimeout ? "не ответил вовремя" : "вернул ошибку"}, повторная попытка ${retryCount}/${maxRetries}...`,
                  );
                  await new Promise((resolve) => setTimeout(resolve, 2000));
                } else {
                  throw new Error(`AI не отвечает после ${maxRetries} попыток`);
                }
              }
            }

            if (!aiResponse) {
              throw new Error("Failed to get AI response after retries");
            }

            if (!aiResponse.ok) {
              const errorText = await aiResponse.text();
              console.error("AI API error:", errorText);
              throw new Error(`AI API error: ${aiResponse.statusText}`);
            }

            const aiData = await aiResponse.json();
            console.log("AI response:", JSON.stringify(aiData));

            // Parse response
            let responseText = "";
            try {
              if (USE_LOVABLE) {
                responseText = aiData?.choices?.[0]?.message?.content?.trim?.() || "";
              } else if (aiData.output && Array.isArray(aiData.output)) {
                const messageOutput = aiData.output.find((item: any) => item.type === "message");
                if (messageOutput && messageOutput.content && Array.isArray(messageOutput.content)) {
                  const textContent = messageOutput.content.find((c: any) => c.type === "output_text");
                  if (textContent && textContent.text) {
                    responseText = textContent.text.trim();
                  }
                }
              }
            } catch (e) {
              console.error("Failed to parse AI response:", e);
              throw new Error("Failed to parse AI response");
            }

            if (!responseText) {
              throw new Error("Empty response from AI");
            }

            console.log("Parsed AI response:", responseText);

            pushToHistory(`AI: ${truncateForMemory(responseText)}`);

            sendMessage("chat", {
              role: "assistant",
              content: responseText,
            });
            await saveMessage("assistant", responseText);

            // Parse commands from response
            if (responseText.includes("COMPLETE")) {
              const summaryMatch = responseText.match(/SUMMARY:\s*(.+?)(?=TESTS_PASSED:|$)/s);
              const testsPassedMatch = responseText.match(/TESTS_PASSED:\s*(true|false)/i);

              const summary = summaryMatch ? summaryMatch[1].trim() : "Тестирование завершено";
              const tests_passed = testsPassedMatch ? testsPassedMatch[1].toLowerCase() === "true" : false;

              const completeMsg = `✅ Тестирование завершено!\n\n${summary}`;
              sendMessage("chat", {
                role: "system",
                content: completeMsg,
              });
              await saveMessage("system", completeMsg);

              await finalizeRun({
                status: "completed",
                tests_passed,
                total_commands: loopCount,
                summary,
                sendEvent: true,
              });

              continueLoop = false;
              break;
            } else if (responseText.includes("COMMAND:")) {
              const commandMatch = responseText.match(/COMMAND:\s*(.+?)(?=\nREASON:|$)/s);
              const reasonMatch = responseText.match(/REASON:\s*(.+?)$/s);

              const command = commandMatch ? commandMatch[1].trim() : "";
              const reason = reasonMatch ? reasonMatch[1].trim() : "Executing command";

              if (!command) {
                const errorMsg = "AI provided invalid command format";
                sendMessage("chat", {
                  role: "system",
                  content: `❌ Ошибка: ${errorMsg}`,
                });
                pushToHistory(`SYSTEM: ${truncateForMemory(errorMsg)}`);
                continue;
              }

              const cmdMsg = `🔧 Выполняю команду:\n\`\`\`bash\n${command}\n\`\`\`\n💭 ${reason}`;
              sendMessage("chat", {
                role: "system",
                content: cmdMsg,
              });
              await saveMessage("system", cmdMsg);

              try {
                const output = await execSSHCommand(`cd ${repoPath} && ${command} 2>&1`);
                const displayOutput =
                  output.length > 2000 ? output.substring(0, 2000) + "\n... (вывод обрезан)" : output;

                const resultMsg = `📤 Результат команды:\n\`\`\`\n${displayOutput}\n\`\`\``;
                sendMessage("chat", {
                  role: "system",
                  content: resultMsg,
                });
                await saveMessage("system", resultMsg);

                pushToHistory(`SYSTEM: Command executed successfully.\nOutput:\n${truncateForMemory(output)}`);
              } catch (error) {
                const errorMsg = `Error executing command: ${error instanceof Error ? error.message : String(error)}`;

                sendMessage("chat", {
                  role: "system",
                  content: `❌ Ошибка: ${errorMsg}`,
                });
                await saveMessage("system", `❌ Ошибка: ${errorMsg}`);

                pushToHistory(`SYSTEM: Command failed.\nError: ${truncateForMemory(errorMsg)}`);
              }
            } else {
              pushToHistory("AI is analyzing...");
            }
          }

          // Ensure run is finalized if AI didn't call complete_testing
          if (!finalized) {
            const summary = "Тестирование завершено без явного результата";
            await finalizeRun({
              status: "completed",
              tests_passed: false,
              total_commands: loopCount,
              summary,
              sendEvent: true,
            });
          }

          // Cleanup
          sendMessage("chat", {
            role: "system",
            content: "🧹 Очистка рабочей директории...",
          });
          await saveMessage("system", "🧹 Очистка рабочей директории...");
          await execSSHCommand(`rm -rf ${workspace}`);

          sshClient.end();
          stopKeepAlive();
          controller.close();
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : String(error);
          sendMessage("error", { message: errorMessage });

          // Update run as failed
          await finalizeRun({ status: "failed", summary: errorMessage, sendEvent: false });

          try {
            await execSSHCommand(`rm -rf ${workspace}`);
          } catch {}

          sshClient.end();
          stopKeepAlive();
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        ...corsHeaders,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    console.error("Error in run-automated-tests:", error);
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
