import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.56.0';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { question, chatHistory, startDate, endDate } = await req.json();
    
    if (!question || typeof question !== 'string') {
      return new Response(
        JSON.stringify({ error: 'Question is required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const OPENAI_KEY = Deno.env.get('OPENAI_KEY');
    const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!OPENAI_KEY) {
      console.error('Missing OPENAI_KEY environment variable');
      return new Response(
        JSON.stringify({ error: 'Server configuration error' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      console.error('Missing Supabase credentials');
      return new Response(
        JSON.stringify({ error: 'Server configuration error' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log('Fetching tasks for knowledge base...');
    if (startDate) console.log('Start date:', startDate);
    if (endDate) console.log('End date:', endDate);

    // Create Supabase client
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

    // Fetch tasks with optional date filtering
    let query = supabase
      .from('tasks')
      .select(`
        id,
        title,
        description,
        status,
        estimated_hours,
        assigned_to,
        assigned_by,
        created_at,
        completed_at,
        deadline,
        github_repo,
        commit_sha,
        branch,
        code_review_passed,
        ai_verification_context
      `);

    // Apply date filters if provided
    if (startDate) {
      query = query.gte('created_at', startDate);
    }
    if (endDate) {
      query = query.lte('created_at', `${endDate}T23:59:59`);
    }

    query = query.order('created_at', { ascending: false });

    const { data: tasks, error: tasksError } = await query;

    if (tasksError) {
      console.error('Error fetching tasks:', tasksError);
      return new Response(
        JSON.stringify({ error: 'Failed to fetch tasks' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Fetch all user profiles to map user IDs to usernames
    const { data: profiles, error: profilesError } = await supabase
      .from('profiles')
      .select('user_id, username, full_name');

    if (profilesError) {
      console.error('Error fetching profiles:', profilesError);
    }

    const profilesMap: Record<string, { username: string; full_name?: string }> = {};
    profiles?.forEach(p => {
      profilesMap[p.user_id] = {
        username: p.username || 'Unknown',
        full_name: p.full_name || undefined
      };
    });

    console.log(`Found ${tasks?.length || 0} tasks`);

    // Format tasks context for LLM
    const tasksContext = (tasks || []).map((task, idx) => {
      const assignedToUser = task.assigned_to ? profilesMap[task.assigned_to] : null;
      const assignedByUser = task.assigned_by ? profilesMap[task.assigned_by] : null;
      
      return `
Задача ${idx + 1}:
- ID: ${task.id}
- Название: ${task.title}
- Описание: ${task.description || 'Нет описания'}
- Статус: ${task.status}
- Оценка времени: ${task.estimated_hours ? `${task.estimated_hours} часов` : 'Не оценено'}
- Назначена на: ${assignedToUser ? `${assignedToUser.username} (${assignedToUser.full_name || 'без ФИО'})` : 'Не назначена'}
- Создал: ${assignedByUser ? `${assignedByUser.username} (${assignedByUser.full_name || 'без ФИО'})` : 'Неизвестно'}
- Дата создания: ${task.created_at}
- Дата завершения: ${task.completed_at || 'Не завершена'}
- Дедлайн: ${task.deadline || 'Не установлен'}
- GitHub репозиторий: ${task.github_repo || 'Не указан'}
- Коммит: ${task.commit_sha || 'Не указан'}
- Ветка: ${task.branch || 'Не указана'}
- Code review: ${task.code_review_passed ? 'Пройден' : 'Не пройден'}
${task.ai_verification_context ? `- Контекст верификации AI:\n${task.ai_verification_context}` : ''}
`;
    }).join('\n---\n');

    const systemPrompt = `Ты - ассистент для администраторов системы управления задачами. Твоя роль - помогать администраторам находить информацию о задачах и работе сотрудников.

У тебя есть доступ ко всем задачам в системе. Отвечай на вопросы администраторов точно и информативно.

КОНТЕКСТ ЗАДАЧ:
${tasksContext}

ИНСТРУКЦИИ:
- Отвечай на русском языке
- Будь конкретным и точным
- Используй данные из задач для обоснования ответов
- Если спрашивают о работе конкретного сотрудника, перечисли его задачи и статус
- Если спрашивают "кто делал X", найди задачи, связанные с темой X
- Помогай вспомнить детали прошлых задач и решений
- Если не можешь найти информацию, честно об этом скажи`;

    // Build conversation messages
    const messages = [
      { role: 'system', content: systemPrompt },
      ...(chatHistory || []),
      { role: 'user', content: question }
    ];

    console.log('Calling OpenAI gpt-5.1-codex...');

    const openaiResponse = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${OPENAI_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'gpt-5.1-codex',
        max_output_tokens: 16000,
        reasoning: { effort: 'high' },
        input: messages
      }),
    });

    if (!openaiResponse.ok) {
      const errorText = await openaiResponse.text();
      console.error('OpenAI API error:', openaiResponse.status, errorText);
      return new Response(
        JSON.stringify({ error: 'AI chat failed' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const openaiData = await openaiResponse.json();
    console.log('OpenAI response received');
    
    // Check for incomplete response
    if (openaiData.status === 'incomplete') {
      console.warn('Response incomplete:', openaiData.incomplete_reason);
    }

    // Log token usage
    if (openaiData.usage) {
      console.log('Token usage:', {
        input: openaiData.usage.input_tokens,
        output: openaiData.usage.output_tokens,
        total: openaiData.usage.total_tokens
      });
    }

    // Extract answer from Responses API format
    let answer = '';
    if (openaiData.output && Array.isArray(openaiData.output)) {
      const messageOutput = openaiData.output.find((item: any) => item.type === 'message');
      if (messageOutput && messageOutput.content) {
        const firstContent = messageOutput.content[0];
        answer = firstContent?.text || firstContent?.output_text || '';
      }
    }

    if (!answer) {
      console.error('Failed to extract answer from response:', JSON.stringify(openaiData));
      answer = 'Не удалось получить ответ';
    }

    return new Response(
      JSON.stringify({ answer }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Error in tasks-knowledge-chat:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
