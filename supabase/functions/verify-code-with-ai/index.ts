import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import "https://deno.land/x/xhr@0.1.0/mod.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { repo, commitSha, taskDescription, taskId } = await req.json();
    
    if (!repo || !commitSha || !taskDescription) {
      return new Response(
        JSON.stringify({ error: 'Repository, commit SHA, and task description are required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const GITHUB_TOKEN = Deno.env.get('GITHUB_TOKEN');
    const OPENAI_KEY = Deno.env.get('OPENAI_KEY');

    if (!GITHUB_TOKEN || !OPENAI_KEY) {
      console.error('Missing required environment variables');
      return new Response(
        JSON.stringify({ error: 'Server configuration error' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log(`Verifying code for repo: ${repo}, commit: ${commitSha}`);

    // Fetch commit details from GitHub
    const commitResponse = await fetch(
      `https://api.github.com/repos/${repo}/commits/${commitSha}`,
      {
        headers: {
          'Authorization': `Bearer ${GITHUB_TOKEN}`,
          'Accept': 'application/vnd.github.v3+json',
          'User-Agent': 'Lovable-Task-Manager',
        },
      }
    );

    if (!commitResponse.ok) {
      console.error('GitHub API error:', commitResponse.status);
      return new Response(
        JSON.stringify({ error: 'Failed to fetch commit from GitHub' }),
        { status: commitResponse.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const commitData = await commitResponse.json();
    
    // Extract changed files and their diffs
    const files = commitData.files || [];
    const changesDescription = files.map((file: any) => {
      return `File: ${file.filename}\nStatus: ${file.status}\nChanges: +${file.additions} -${file.deletions}\n\nPatch:\n${file.patch || 'No patch available'}`;
    }).join('\n\n---\n\n');

    // Use OpenAI to verify the code matches the task requirements
    const prompt = `You are a code reviewer. You need to verify if the code changes match the task requirements.

Task Description:
${taskDescription}

Commit Message:
${commitData.commit.message}

Code Changes:
${changesDescription}

Please analyze if the code changes properly implement the task requirements. Consider:
1. Does the code address the task requirements?
2. Is the implementation correct and complete?
3. Are there any obvious bugs or issues?
4. Does the commit message relate to the task?

Respond with a JSON object in this format:
{
  "passed": true/false,
  "confidence": 0-100,
  "feedback": "detailed explanation of your assessment",
  "issues": ["list of any issues found, or empty array if none"]
}`;

    console.log('Sending verification request to OpenAI using gpt-5-codex...');

    const openaiResponse = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${OPENAI_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'gpt-5-codex',
        instructions: 'You are a helpful code reviewer. Always respond with valid JSON in the exact format specified.',
        input: prompt,
        max_output_tokens: 2000
      }),
    });

    if (!openaiResponse.ok) {
      const errorText = await openaiResponse.text();
      console.error('OpenAI API error:', openaiResponse.status, errorText);
      return new Response(
        JSON.stringify({ error: 'AI verification failed' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const openaiData = await openaiResponse.json();
    console.log('OpenAI raw response:', JSON.stringify(openaiData));
    
    // Extract reasoning summary from gpt-5-codex response
    const reasoningOutput = openaiData.output?.find((item: any) => item.type === 'reasoning');
    
    // Parse response from gpt-5-codex (Responses API format)
    let aiResponse;
    try {
      // gpt-5-codex uses the Responses API format with output_text type
      if (openaiData.output && Array.isArray(openaiData.output)) {
        const messageOutput = openaiData.output.find((item: any) => item.type === 'message');
        if (messageOutput && messageOutput.content && Array.isArray(messageOutput.content)) {
          const textContent = messageOutput.content.find((c: any) => c.type === 'output_text');
          if (textContent && textContent.text) {
            // Remove markdown code blocks if present
            let jsonText = textContent.text.trim();
            if (jsonText.startsWith('```json')) {
              jsonText = jsonText.replace(/^```json\n/, '').replace(/\n```$/, '');
            } else if (jsonText.startsWith('```')) {
              jsonText = jsonText.replace(/^```\n/, '').replace(/\n```$/, '');
            }
            aiResponse = JSON.parse(jsonText);
          }
        }
      }
      
      if (!aiResponse) {
        console.error('Failed to extract response. Full output:', JSON.stringify(openaiData.output));
        throw new Error('Invalid response format from OpenAI');
      }
    } catch (parseError) {
      console.error('Error parsing OpenAI response:', parseError);
      return new Response(
        JSON.stringify({ 
          error: 'Failed to parse AI response', 
          details: parseError instanceof Error ? parseError.message : 'Unknown parse error',
          rawResponse: openaiData 
        }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log('AI verification result:', aiResponse);

    // Save reasoning and context to database if taskId provided
    if (taskId) {
      const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
      const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
      
      const updateResponse = await fetch(`${SUPABASE_URL}/rest/v1/tasks?id=eq.${taskId}`, {
        method: 'PATCH',
        headers: {
          'Authorization': `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
          'apikey': SUPABASE_SERVICE_ROLE_KEY,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ai_reasoning_summary: reasoningOutput,
          ai_verification_context: prompt,
          ai_full_response: openaiData,
        }),
      });

      if (!updateResponse.ok) {
        console.error('Failed to update task with AI data:', await updateResponse.text());
      }
    }

    return new Response(
      JSON.stringify({
        passed: aiResponse.passed,
        confidence: aiResponse.confidence,
        feedback: aiResponse.feedback,
        issues: aiResponse.issues || [],
        commitInfo: {
          message: commitData.commit.message,
          author: commitData.commit.author.name,
          date: commitData.commit.author.date,
          filesChanged: files.length,
        }
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Error in verify-code-with-ai:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});