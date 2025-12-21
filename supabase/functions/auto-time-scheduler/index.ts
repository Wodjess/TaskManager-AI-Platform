import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.56.0';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  // === DIAGNOSTIC LOGGING START ===
  const requestStartTime = new Date();
  const serverTimeUTC = requestStartTime.toISOString();
  const serverTimestamp = requestStartTime.getTime();
  
  console.log('='.repeat(60));
  console.log('AUTO-TIME-SCHEDULER INVOKED');
  console.log('='.repeat(60));
  console.log(`[TIMING] Server UTC time: ${serverTimeUTC}`);
  console.log(`[TIMING] Server timestamp (ms): ${serverTimestamp}`);
  console.log(`[TIMING] Request method: ${req.method}`);
  console.log(`[TIMING] Request URL: ${req.url}`);
  
  // Log all incoming headers for debugging
  const headersObj: Record<string, string> = {};
  req.headers.forEach((value, key) => {
    // Mask sensitive values
    if (key.toLowerCase().includes('secret') || key.toLowerCase().includes('authorization')) {
      headersObj[key] = value ? `***${value.slice(-4)}` : 'EMPTY';
    } else {
      headersObj[key] = value;
    }
  });
  console.log(`[HEADERS] Received headers:`, JSON.stringify(headersObj, null, 2));
  // === DIAGNOSTIC LOGGING END ===

  if (req.method === 'OPTIONS') {
    console.log('[INFO] CORS preflight request, returning 200');
    return new Response(null, { headers: corsHeaders });
  }

  const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const CRON_SECRET = Deno.env.get('CRON_SECRET');

  // Log environment variable presence (not values!)
  console.log(`[ENV] SUPABASE_URL configured: ${!!SUPABASE_URL}`);
  console.log(`[ENV] SUPABASE_SERVICE_ROLE_KEY configured: ${!!SUPABASE_SERVICE_ROLE_KEY}`);
  console.log(`[ENV] CRON_SECRET configured: ${!!CRON_SECRET}`);
  if (CRON_SECRET) {
    console.log(`[ENV] CRON_SECRET length: ${CRON_SECRET.length}, last 4 chars: ***${CRON_SECRET.slice(-4)}`);
  }

  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    console.error('[ERROR] Missing Supabase environment variables');
    return new Response(
      JSON.stringify({ error: 'Missing Supabase environment variables' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  // Verify cron secret with detailed logging
  const cronSecretHeader = req.headers.get('x-cron-secret');
  console.log(`[AUTH] x-cron-secret header present: ${!!cronSecretHeader}`);
  if (cronSecretHeader) {
    console.log(`[AUTH] x-cron-secret header length: ${cronSecretHeader.length}, last 4 chars: ***${cronSecretHeader.slice(-4)}`);
  }
  
  if (!CRON_SECRET) {
    console.error('[AUTH] 401 Unauthorized - CRON_SECRET not configured in environment');
    return new Response(
      JSON.stringify({ error: 'Unauthorized', reason: 'CRON_SECRET not configured' }),
      { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
  
  if (!cronSecretHeader) {
    console.error('[AUTH] 401 Unauthorized - x-cron-secret header missing from request');
    return new Response(
      JSON.stringify({ error: 'Unauthorized', reason: 'x-cron-secret header missing' }),
      { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
  
  if (cronSecretHeader !== CRON_SECRET) {
    console.error('[AUTH] 401 Unauthorized - x-cron-secret header does NOT match CRON_SECRET');
    console.error(`[AUTH] Header last 4: ***${cronSecretHeader.slice(-4)} vs ENV last 4: ***${CRON_SECRET.slice(-4)}`);
    console.error(`[AUTH] Header length: ${cronSecretHeader.length} vs ENV length: ${CRON_SECRET.length}`);
    return new Response(
      JSON.stringify({ error: 'Unauthorized', reason: 'Secret mismatch' }),
      { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
  
  console.log('[AUTH] ✓ CRON_SECRET validation passed');

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

  console.log('[INFO] Auto Time Scheduler started - authentication successful');

  try {
    // Get current date with timezone awareness logging
    const now = new Date();
    const targetDate = now.toISOString().split('T')[0];
    const targetDateLocal = now.toLocaleDateString('en-CA'); // YYYY-MM-DD format
    
    console.log(`[DATE] Current Date object: ${now.toString()}`);
    console.log(`[DATE] ISO string: ${now.toISOString()}`);
    console.log(`[DATE] Target date (from ISO): ${targetDate}`);
    console.log(`[DATE] Target date (local): ${targetDateLocal}`);
    console.log(`[DATE] UTC hours: ${now.getUTCHours()}:${now.getUTCMinutes()}`);
    console.log(`[DATE] Timezone offset (minutes): ${now.getTimezoneOffset()}`);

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

        // Step 1: Get workspace members user_ids
        const { data: workspaceMembers, error: membersError } = await supabase
          .from('workspace_members')
          .select('user_id')
          .eq('workspace_id', workspace.id);

        if (membersError) {
          console.error(`[WORKSPACE] ${workspace.name}: Error fetching members:`, membersError);
          results.push({
            workspace_id: workspace.id,
            workspace_name: workspace.name,
            status: 'error',
            error: `Members fetch error: ${membersError.message}`
          });
          continue;
        }

        if (!workspaceMembers || workspaceMembers.length === 0) {
          console.log(`[WORKSPACE] ${workspace.name}: No members found, skipping`);
          results.push({
            workspace_id: workspace.id,
            workspace_name: workspace.name,
            status: 'skipped',
            error: 'No workspace members'
          });
          continue;
        }

        // Step 2: Extract user_id array
        const memberUserIds = workspaceMembers.map(m => m.user_id);
        console.log(`[WORKSPACE] ${workspace.name}: Found ${memberUserIds.length} members`);

        // Step 3: Check if any members have auto_time_enabled
        const { data: autoTimeUsers, error: autoTimeError } = await supabase
          .from('profiles')
          .select('user_id')
          .eq('auto_time_enabled', true)
          .in('user_id', memberUserIds);

        if (autoTimeError) {
          console.error(`[WORKSPACE] ${workspace.name}: Error fetching auto_time users:`, autoTimeError);
          results.push({
            workspace_id: workspace.id,
            workspace_name: workspace.name,
            status: 'error',
            error: `Auto time users fetch error: ${autoTimeError.message}`
          });
          continue;
        }

        // Log auto_time users count
        const autoTimeUserCount = autoTimeUsers?.length || 0;
        console.log(`[WORKSPACE] ${workspace.name}: Found ${autoTimeUserCount} users with auto_time_enabled`);
        
        if (autoTimeUserCount === 0) {
          console.log(`[WORKSPACE] ${workspace.name}: No users with auto_time_enabled, skipping`);
          results.push({
            workspace_id: workspace.id,
            workspace_name: workspace.name,
            status: 'skipped',
            error: 'No users with auto_time_enabled'
          });
          continue;
        }

        // Call estimate-commit-hours for this workspace
        console.log(`[WORKSPACE] ${workspace.name}: Calling estimate-commit-hours with date=${targetDate}`);
        const estimateStartTime = Date.now();
        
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

        const estimateDuration = Date.now() - estimateStartTime;
        console.log(`[WORKSPACE] ${workspace.name}: estimate-commit-hours response status: ${response.status} (took ${estimateDuration}ms)`);

        if (!response.ok) {
          const errorText = await response.text();
          console.error(`[ERROR] Failed to trigger estimate-commit-hours for ${workspace.name}:`, errorText);
          results.push({
            workspace_id: workspace.id,
            workspace_name: workspace.name,
            status: 'error',
            error: `HTTP ${response.status}: ${errorText}`
          });
        } else {
          const result = await response.json();
          console.log(`[SUCCESS] ${workspace.name}: estimate-commit-hours result:`, JSON.stringify(result));
          results.push({
            workspace_id: workspace.id,
            workspace_name: workspace.name,
            status: 'success',
            ...result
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

    const totalDuration = Date.now() - requestStartTime.getTime();
    console.log('='.repeat(60));
    console.log(`[COMPLETE] Auto Time Scheduler finished`);
    console.log(`[COMPLETE] Total duration: ${totalDuration}ms`);
    console.log(`[COMPLETE] Processed ${workspaces.length} workspaces`);
    console.log(`[COMPLETE] Results summary:`, JSON.stringify(results.map(r => ({ 
      workspace: r.workspace_name, 
      status: r.status 
    }))));
    console.log('='.repeat(60));

    return new Response(
      JSON.stringify({
        message: 'Auto Time Scheduler completed',
        date: targetDate,
        server_time_utc: serverTimeUTC,
        total_workspaces: workspaces.length,
        duration_ms: totalDuration,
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
