import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";
import { createVerificationJob, getVerificationCorsHeaders } from "../services/verification/index.ts";
import { determineGitProvider } from "../services/git/index.ts";
import { getWorkspaceContextFromToken, getWorkspaceSecrets } from "../workspace-utils.ts";

export interface StartVerificationDependencies {
  createSupabaseClient?: typeof createClient;
  getWorkspaceContextFromToken?: typeof getWorkspaceContextFromToken;
  getWorkspaceSecrets?: typeof getWorkspaceSecrets;
  determineGitProvider?: typeof determineGitProvider;
  createVerificationJob?: typeof createVerificationJob;
  corsHeaders?: Record<string, string>;
}

export function createStartVerificationHandler(deps: StartVerificationDependencies = {}) {
  const createSupabaseClient = deps.createSupabaseClient ?? createClient;
  const resolveWorkspaceContext = deps.getWorkspaceContextFromToken ?? getWorkspaceContextFromToken;
  const loadWorkspaceSecrets = deps.getWorkspaceSecrets ?? getWorkspaceSecrets;
  const resolveGitProvider = deps.determineGitProvider ?? determineGitProvider;
  const createJob = deps.createVerificationJob ?? createVerificationJob;
  const corsHeaders = deps.corsHeaders ?? getVerificationCorsHeaders();

  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    try {
      const { repo, commitSha, taskDescription, taskId, workspaceId: requestWorkspaceId } = await req.json();

      if (!repo || !commitSha || !taskDescription) {
        throw new Error("Missing required parameters: repo, commitSha, or taskDescription");
      }

      const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
      const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
      const supabase = createSupabaseClient(supabaseUrl, supabaseServiceKey);

      let workspaceId = requestWorkspaceId;
      let secrets = null;

      if (!workspaceId) {
        const authHeader = req.headers.get("authorization");
        if (authHeader) {
          const token = authHeader.replace("Bearer ", "");
          const workspaceContext = await resolveWorkspaceContext(supabaseUrl, supabaseServiceKey, token);
          if (workspaceContext) {
            workspaceId = workspaceContext.workspaceId;
            secrets = workspaceContext.secrets;
          }
        }
      }

      if (!workspaceId) {
        throw new Error("Workspace ID is required");
      }

      if (!secrets) {
        secrets = await loadWorkspaceSecrets(supabaseUrl, supabaseServiceKey, workspaceId);
      }
      const gitProvider = resolveGitProvider(secrets);

      if (!gitProvider) {
        throw new Error("No Git provider configured for this workspace");
      }

      const job = await createJob({
        supabase,
        repo,
        commitSha,
        taskDescription,
        taskId,
      });

      return new Response(
        JSON.stringify({
          jobId: job.id,
          status: "pending",
          message: "Verification started in background",
        }),
        {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
          status: 202,
        },
      );
    } catch (error) {
      console.error("[start-verification] Error:", error);
      return new Response(JSON.stringify({ error: error instanceof Error ? error.message : "Unknown error" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
  };
}
