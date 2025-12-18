import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3';
import { getWorkspaceContextFromToken } from "../_shared/workspace-utils.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { jobId } = await req.json();

    if (!jobId) {
      throw new Error('Missing required parameter: jobId');
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // Get workspace context from token for authorization
    const authHeader = req.headers.get('Authorization') ?? '';
    const token = authHeader.replace('Bearer ', '');
    
    let userWorkspaceId: string | null = null;
    if (token) {
      const workspaceContext = await getWorkspaceContextFromToken(supabaseUrl, supabaseServiceKey, token);
      userWorkspaceId = workspaceContext?.workspaceId || null;
    }

    console.log('[check-verification] Checking job:', jobId, 'user workspace:', userWorkspaceId);

    // Fetch verification job
    const { data: job, error: jobError } = await supabase
      .from('verification_jobs')
      .select('*, tasks!verification_jobs_task_id_fkey(workspace_id)')
      .eq('id', jobId)
      .single();

    if (jobError || !job) {
      console.error('[check-verification] Job not found:', jobError);
      throw new Error('Verification job not found');
    }

    // Workspace isolation check: verify that the job belongs to a task in user's workspace
    const taskWorkspaceId = job.tasks?.workspace_id;
    
    if (userWorkspaceId && taskWorkspaceId && userWorkspaceId !== taskWorkspaceId) {
      console.error('[check-verification] Workspace mismatch - user workspace:', userWorkspaceId, 'task workspace:', taskWorkspaceId);
      return new Response(
        JSON.stringify({ error: 'Access denied: verification job belongs to another workspace' }),
        {
          status: 403,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        }
      );
    }

    console.log('[check-verification] Job status:', job.status);

    return new Response(
      JSON.stringify({
        jobId: job.id,
        status: job.status,
        result: job.result,
        errorMessage: job.error_message,
        createdAt: job.created_at,
        updatedAt: job.updated_at,
        completedAt: job.completed_at
      }),
      {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200
      }
    );

  } catch (error) {
    console.error('[check-verification] Error:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }),
      {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    );
  }
});
