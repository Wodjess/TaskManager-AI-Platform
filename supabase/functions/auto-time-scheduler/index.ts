import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.56.0';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const CRON_SECRET = Deno.env.get('CRON_SECRET');

  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    console.error('Missing Supabase environment variables');
    return new Response(
      JSON.stringify({ error: 'Missing Supabase environment variables' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  // Verify cron secret
  const cronSecretHeader = req.headers.get('x-cron-secret');
  if (!CRON_SECRET || cronSecretHeader !== CRON_SECRET) {
    console.error('Invalid or missing cron secret');
    return new Response(
      JSON.stringify({ error: 'Unauthorized' }),
      { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

  console.log('Auto Time Scheduler started');

  try {
    // Get current date
    const targetDate = new Date().toISOString().split('T')[0];

    // Fetch all active workspaces with Git credentials configured
    const { data: workspaces, error: workspacesError } = await supabase
      .from('workspaces')
      .select('id, name')
      .eq('is_active', true);

    if (workspacesError) {
      console.error('Error fetching workspaces:', workspacesError);
      return new Response(
        JSON.stringify({ error: 'Failed to fetch workspaces' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (!workspaces || workspaces.length === 0) {
      console.log('No active workspaces found');
      return new Response(
        JSON.stringify({ message: 'No active workspaces found', processed: 0 }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const results: { workspace_id: string; workspace_name: string; status: string; error?: string }[] = [];

    for (const workspace of workspaces) {
      console.log(`Processing workspace: ${workspace.name} (${workspace.id})`);

      try {
        // Check if workspace has Git provider configured
        const { data: secrets } = await supabase
          .from('workspace_secrets')
          .select('secret_key')
          .eq('workspace_id', workspace.id)
          .in('secret_key', ['GITLAB_TOKEN', 'GITHUB_TOKEN']);

        if (!secrets || secrets.length === 0) {
          console.log(`Workspace ${workspace.name} has no Git provider configured, skipping`);
          results.push({
            workspace_id: workspace.id,
            workspace_name: workspace.name,
            status: 'skipped',
            error: 'No Git provider configured'
          });
          continue;
        }

        // Check if workspace has any users with auto_time_enabled
        const { data: autoTimeUsers } = await supabase
          .from('profiles')
          .select('user_id')
          .eq('auto_time_enabled', true)
          .in('user_id', 
            supabase
              .from('workspace_members')
              .select('user_id')
              .eq('workspace_id', workspace.id)
          );

        // Call estimate-commit-hours for this workspace
        const response = await fetch(`${SUPABASE_URL}/functions/v1/estimate-commit-hours`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-cron-secret': CRON_SECRET,
          },
          body: JSON.stringify({ 
            date: targetDate,
            workspaceId: workspace.id
          }),
        });

        if (!response.ok) {
          const errorText = await response.text();
          console.error(`Failed to trigger estimate-commit-hours for ${workspace.name}:`, errorText);
          results.push({
            workspace_id: workspace.id,
            workspace_name: workspace.name,
            status: 'error',
            error: errorText
          });
        } else {
          const result = await response.json();
          console.log(`Successfully triggered estimate-commit-hours for ${workspace.name}:`, result);
          results.push({
            workspace_id: workspace.id,
            workspace_name: workspace.name,
            status: 'success'
          });
        }

        // Small delay between workspace processing to avoid rate limits
        await new Promise(resolve => setTimeout(resolve, 1000));

      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        console.error(`Error processing workspace ${workspace.name}:`, errorMessage);
        results.push({
          workspace_id: workspace.id,
          workspace_name: workspace.name,
          status: 'error',
          error: errorMessage
        });
      }
    }

    console.log('Auto Time Scheduler completed', results);

    return new Response(
      JSON.stringify({
        message: 'Auto Time Scheduler completed',
        date: targetDate,
        total_workspaces: workspaces.length,
        results
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error('Auto Time Scheduler error:', errorMessage);
    return new Response(
      JSON.stringify({ error: errorMessage }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
