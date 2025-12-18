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

  // Verify cron secret for scheduled calls
  const authHeader = req.headers.get('Authorization');
  if (authHeader) {
    const token = authHeader.replace('Bearer ', '');
    if (CRON_SECRET && token !== CRON_SECRET) {
      console.error('Invalid cron secret');
      return new Response(
        JSON.stringify({ error: 'Unauthorized' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

  console.log('AI Writer Scheduler started');

  try {
    // Fetch all workspaces with enabled AI Writer
    const { data: enabledWorkspaces, error: settingsError } = await supabase
      .from('ai_writer_settings')
      .select(`
        workspace_id,
        days_period,
        workspaces!inner(id, name, is_active)
      `)
      .eq('enabled', true);

    if (settingsError) {
      console.error('Error fetching ai_writer_settings:', settingsError);
      return new Response(
        JSON.stringify({ error: 'Failed to fetch AI Writer settings' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (!enabledWorkspaces || enabledWorkspaces.length === 0) {
      console.log('No workspaces with enabled AI Writer found');
      return new Response(
        JSON.stringify({ message: 'No workspaces with enabled AI Writer', processed: 0 }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Filter only active workspaces
    const activeWorkspaces = enabledWorkspaces.filter(
      (ws: any) => ws.workspaces?.is_active === true
    );

    console.log(`Found ${activeWorkspaces.length} active workspaces with enabled AI Writer`);

    const results: { workspace_id: string; workspace_name: string; status: string; error?: string }[] = [];

    // Process each workspace
    for (const workspaceSetting of activeWorkspaces) {
      const workspaceId = workspaceSetting.workspace_id;
      const workspaceName = (workspaceSetting as any).workspaces?.name || 'Unknown';
      const daysPeriod = workspaceSetting.days_period || 7;

      console.log(`Processing workspace: ${workspaceName} (${workspaceId}) with days_period: ${daysPeriod}`);

      try {
        // Check if workspace has Git provider configured
        const { data: secrets } = await supabase
          .from('workspace_secrets')
          .select('secret_key')
          .eq('workspace_id', workspaceId)
          .in('secret_key', ['GITLAB_TOKEN', 'GITHUB_TOKEN']);

        if (!secrets || secrets.length === 0) {
          console.log(`Workspace ${workspaceName} has no Git provider configured, skipping`);
          results.push({
            workspace_id: workspaceId,
            workspace_name: workspaceName,
            status: 'skipped',
            error: 'No Git provider configured'
          });
          continue;
        }

        // Call update-documentation for this workspace
        const response = await fetch(`${SUPABASE_URL}/functions/v1/update-documentation`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
            'x-workspace-id': workspaceId,
          },
          body: JSON.stringify({ 
            days: daysPeriod,
            workspaceId: workspaceId
          }),
        });

        if (!response.ok) {
          const errorText = await response.text();
          console.error(`Failed to trigger update-documentation for ${workspaceName}:`, errorText);
          results.push({
            workspace_id: workspaceId,
            workspace_name: workspaceName,
            status: 'error',
            error: errorText
          });
        } else {
          const result = await response.json();
          console.log(`Successfully triggered update-documentation for ${workspaceName}:`, result);
          results.push({
            workspace_id: workspaceId,
            workspace_name: workspaceName,
            status: 'success'
          });
        }

        // Small delay between workspace processing to avoid rate limits
        await new Promise(resolve => setTimeout(resolve, 1000));

      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        console.error(`Error processing workspace ${workspaceName}:`, errorMessage);
        results.push({
          workspace_id: workspaceId,
          workspace_name: workspaceName,
          status: 'error',
          error: errorMessage
        });
      }
    }

    console.log('AI Writer Scheduler completed', results);

    return new Response(
      JSON.stringify({
        message: 'AI Writer Scheduler completed',
        total_workspaces: activeWorkspaces.length,
        results
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error('AI Writer Scheduler error:', errorMessage);
    return new Response(
      JSON.stringify({ error: errorMessage }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
