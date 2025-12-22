import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.56.0";
import { determineGitProvider } from "../_shared/services/git/index.ts";
import { processFullProjectDocumentation } from "../_shared/services/documentation/full-project.ts";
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
    const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return new Response(JSON.stringify({ error: "Server configuration error" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
    const { data: jobs, error: jobsError } = await supabase
      .from("documentation_updates")
      .select("*")
      .eq("status", "queued")
      .order("run_date", { ascending: true })
      .limit(5);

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
      const workspaceId = job.workspace_id as string | null;
      if (!workspaceId) {
        await supabase
          .from("documentation_updates")
          .update({
            status: "error",
            details: [{ status: "error", message: "Workspace ID missing for documentation job" }],
          })
          .eq("id", job.id);
        continue;
      }

      const secrets = await getWorkspaceSecrets(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, workspaceId);
      const gitProvider = determineGitProvider(secrets);

      if (!gitProvider) {
        await supabase
          .from("documentation_updates")
          .update({
            status: "error",
            details: [{ status: "error", message: "No Git provider configured for this workspace" }],
          })
          .eq("id", job.id);
        continue;
      }

      await supabase
        .from("documentation_updates")
        .update({
          status: "scanning",
          details: [{ status: "scanning", message: "Сканирование всех репозиториев..." }],
        })
        .eq("id", job.id);

      await processFullProjectDocumentation({
        jobId: job.id,
        gitProvider,
        supabase,
        workspaceId,
      });

      processed += 1;
    }

    return new Response(JSON.stringify({ processed }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (error) {
    console.error("Error in process-full-project-documentation:", error);
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : "Unknown error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
