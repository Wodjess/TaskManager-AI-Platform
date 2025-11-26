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

    // Load existing verification history if taskId provided
    let verificationHistory = [];
    if (taskId) {
      const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
      const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
      
      const taskResponse = await fetch(`${SUPABASE_URL}/rest/v1/tasks?id=eq.${taskId}&select=verification_history`, {
        headers: {
          'Authorization': `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
          'apikey': SUPABASE_SERVICE_ROLE_KEY,
        },
      });

      if (taskResponse.ok) {
        const taskData = await taskResponse.json();
        if (taskData && taskData[0] && taskData[0].verification_history) {
          verificationHistory = taskData[0].verification_history;
          console.log(`Loaded ${verificationHistory.length} previous verification attempts`);
        }
      }
    }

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
    
    // Extract changed files and fetch their full content
    const files = commitData.files || [];
    
    // Fetch full content of each changed file
    const fileContents = await Promise.all(
      files.map(async (file: any) => {
        try {
          // Skip deleted files
          if (file.status === 'removed') {
            return `File: ${file.filename}\nStatus: deleted\n`;
          }
          
          // Fetch full file content from GitHub
          const contentResponse = await fetch(
            `https://api.github.com/repos/${repo}/contents/${file.filename}?ref=${commitSha}`,
            {
              headers: {
                'Authorization': `Bearer ${GITHUB_TOKEN}`,
                'Accept': 'application/vnd.github.v3+json',
                'User-Agent': 'Lovable-Task-Manager',
              },
            }
          );
          
          if (!contentResponse.ok) {
            console.error(`Failed to fetch content for ${file.filename}:`, contentResponse.status);
            return `File: ${file.filename}\nStatus: ${file.status}\nError: Could not fetch full content\n`;
          }
          
          const contentData = await contentResponse.json();
          
          // Decode base64 content - GitHub returns base64 encoded content
          const base64Content = contentData.content.replace(/\n/g, '');
          
          try {
            // Use standard base64 decoding
            const binaryString = atob(base64Content);
            const bytes = new Uint8Array(binaryString.length);
            for (let i = 0; i < binaryString.length; i++) {
              bytes[i] = binaryString.charCodeAt(i);
            }
            const content = new TextDecoder('utf-8').decode(bytes);
            
            return `File: ${file.filename}\nStatus: ${file.status}\nChanges: +${file.additions} -${file.deletions}\n\nFull file content:\n${content}`;
          } catch (decodeError) {
            console.error(`Failed to decode ${file.filename}:`, decodeError);
            // Fallback to showing patch if decoding fails
            return `File: ${file.filename}\nStatus: ${file.status}\nChanges: +${file.additions} -${file.deletions}\n\nPatch:\n${file.patch || 'No patch available'}`;
          }
        } catch (error) {
          console.error(`Error fetching content for ${file.filename}:`, error);
          return `File: ${file.filename}\nStatus: ${file.status}\nError: ${error instanceof Error ? error.message : 'Unknown error'}\n`;
        }
      })
    );
    
    const changesDescription = fileContents.join('\n\n---\n\n');

    // Build history context
    let historyContext = '';
    if (verificationHistory.length > 0) {
      historyContext = '\n\nPrevious verification attempts:\n' + 
        verificationHistory.map((attempt: any, index: number) => {
          return `
Attempt ${index + 1} (${new Date(attempt.timestamp).toLocaleString()}):
Commit: ${attempt.commit_sha.substring(0, 7)} - ${attempt.commit_message}
Result: ${attempt.result.passed ? 'PASSED' : 'FAILED'} (Confidence: ${attempt.result.confidence}%)
Feedback: ${attempt.result.feedback}
${attempt.result.issues.length > 0 ? 'Issues: ' + attempt.result.issues.join('; ') : ''}
`;
        }).join('\n---\n');
    }

    // Use OpenAI to verify the code matches the task requirements
    const prompt = `You are a code reviewer. You need to verify if the code changes match the task requirements.

Task Description:
${taskDescription}
${historyContext}

Current commit being verified:
Commit Message:
${commitData.commit.message}

Changed Files (Full Content):
${changesDescription}

Please analyze if the code changes properly implement the task requirements. You have access to the complete file contents, not just the diffs. Consider:
1. Does the code address the task requirements?
2. Is the implementation correct and complete?
3. Are there any obvious bugs or issues?
4. Does the commit message relate to the task?
5. IMPORTANT: Consider all previous verification attempts above. If previous commits had partial implementations, check if the current commit completes the task.

Respond with a JSON object in this format:
{
  "passed": true/false,
  "confidence": 0-100,
  "feedback": "detailed explanation of your assessment",
  "issues": ["list of any issues found, or empty array if none"]
}`;

    console.log('Sending verification request to OpenAI using o3 (reasoning model)...');

    const openaiResponse = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${OPENAI_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'o3-2025-04-16',
        messages: [
          {
            role: 'system',
            content: 'You are a helpful code reviewer. Always respond with valid JSON in the exact format specified. Do not include any markdown formatting or code blocks - return only the raw JSON object. Be concise in your feedback.'
          },
          {
            role: 'user',
            content: prompt
          }
        ],
        response_format: { type: 'json_object' },
        max_completion_tokens: 8000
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
    console.log('OpenAI response status:', openaiData.choices?.[0]?.finish_reason);
    console.log('Token usage:', JSON.stringify(openaiData.usage));
    
    // Parse response from Chat Completions API
    let aiResponse;
    try {
      const messageContent = openaiData.choices?.[0]?.message?.content;
      const finishReason = openaiData.choices?.[0]?.finish_reason;
      
      // Handle case where model ran out of tokens
      if (finishReason === 'length' && !messageContent) {
        console.error('Model hit token limit without producing output');
        return new Response(
          JSON.stringify({ 
            error: 'AI verification timeout', 
            details: 'The code review took too long. Try with a smaller commit or simpler changes.',
            rawResponse: openaiData 
          }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
      
      if (!messageContent) {
        console.error('No message content in response:', JSON.stringify(openaiData));
        throw new Error('No content in OpenAI response');
      }
      
      aiResponse = JSON.parse(messageContent);
      
      // Validate required fields
      if (typeof aiResponse.passed !== 'boolean') {
        throw new Error('Missing or invalid "passed" field');
      }
      if (typeof aiResponse.confidence !== 'number') {
        throw new Error('Missing or invalid "confidence" field');
      }
      if (typeof aiResponse.feedback !== 'string') {
        throw new Error('Missing or invalid "feedback" field');
      }
      if (!Array.isArray(aiResponse.issues)) {
        aiResponse.issues = [];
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
      
      // Add current verification to history
      const newHistoryEntry = {
        timestamp: new Date().toISOString(),
        commit_sha: commitSha,
        commit_message: commitData.commit.message,
        commit_author: commitData.commit.author.name,
        files_changed: files.length,
        changes_diff: changesDescription,
        result: aiResponse
      };
      
      const updatedHistory = [...verificationHistory, newHistoryEntry];
      
      const updateResponse = await fetch(`${SUPABASE_URL}/rest/v1/tasks?id=eq.${taskId}`, {
        method: 'PATCH',
        headers: {
          'Authorization': `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
          'apikey': SUPABASE_SERVICE_ROLE_KEY,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ai_verification_context: prompt,
          ai_full_response: openaiData,
          verification_history: updatedHistory,
        }),
      });

      if (!updateResponse.ok) {
        console.error('Failed to update task with AI data:', await updateResponse.text());
      } else {
        console.log(`Updated verification history with ${updatedHistory.length} total attempts`);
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