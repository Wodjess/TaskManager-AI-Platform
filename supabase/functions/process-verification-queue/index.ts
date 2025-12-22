import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";
import { determineGitProvider } from "../_shared/services/git/index.ts";
import { processVerificationJob } from "../_shared/services/verification/index.ts";
import { getWorkspaceSecrets } from "../_shared/workspace-utils.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!supabaseUrl || !supabaseServiceKey) {
      return new Response(JSON.stringify({ error: "Server configuration error" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(supabaseUrl, supabaseServiceKey);
    let body: { jobId?: string; limit?: number } = {};

    try {
      body = await req.json();
    } catch {
      body = {};
    }

    let query = supabase.from("verification_jobs").select("*").eq("status", "pending");
    if (body.jobId) {
      query = query.eq("id", body.jobId);
    }

    const { data: jobs, error: jobsError } = await query.limit(body.limit || 5);

    if (jobsError) {
      throw jobsError;
    }

    if (!jobs || jobs.length === 0) {
      return new Response(JSON.stringify({ processed: 0 }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    let processed = 0;

    for (const job of jobs) {
      try {
        let workspaceId: string | null = job.workspace_id || null;

        if (!workspaceId && job.task_id) {
          const { data: taskData } = await supabase
            .from("tasks")
            .select("workspace_id")
            .eq("id", job.task_id)
            .maybeSingle();
          workspaceId = taskData?.workspace_id || null;
        }

        if (!workspaceId) {
          throw new Error("Workspace ID is required for verification job");
        }

        const secrets = await getWorkspaceSecrets(supabaseUrl, supabaseServiceKey, workspaceId);
        const gitProvider = determineGitProvider(secrets);

        if (!gitProvider) {
          throw new Error("No Git provider configured for this workspace");
        }

        await processVerificationJob({
          supabase,
          supabaseUrl,
          supabaseKey: supabaseServiceKey,
          job,
          gitProvider,
          workspaceId,
          secrets,
        });

        processed += 1;
      } catch (error) {
        console.error("[verification-queue] Processing failed:", error);
        await supabase
          .from("verification_jobs")
          .update({
            status: "failed",
            error_message: error instanceof Error ? error.message : "Unknown error",
            completed_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq("id", job.id);
      }
    }

    return new Response(JSON.stringify({ processed }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("[verification-queue] Error:", error);
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : "Unknown error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
