import { createClient } from "https://esm.sh/@supabase/supabase-js@2.56.0";
import { getWorkspaceContextFromToken } from "../workspace-utils.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

export interface FullProjectDocumentationDependencies {
  createSupabaseClient?: typeof createClient;
  getWorkspaceContextFromToken?: typeof getWorkspaceContextFromToken;
  corsHeaders?: Record<string, string>;
}

export function createFullProjectDocumentationHandler(deps: FullProjectDocumentationDependencies = {}) {
  const createSupabaseClient = deps.createSupabaseClient ?? createClient;
  const resolveWorkspaceContext = deps.getWorkspaceContextFromToken ?? getWorkspaceContextFromToken;
  const resolvedCorsHeaders = deps.corsHeaders ?? corsHeaders;

  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") {
      return new Response(null, { headers: resolvedCorsHeaders });
    }

    try {
      const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
      const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

      if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
        console.error("Missing Supabase environment variables");
        return new Response(JSON.stringify({ error: "Server configuration error" }), {
          status: 500,
          headers: { ...resolvedCorsHeaders, "Content-Type": "application/json" },
        });
      }

      const supabase = createSupabaseClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

      let workspaceId: string | null = null;
      let hasGitProvider = false;
      const authHeader = req.headers.get("Authorization");

      if (authHeader) {
        const token = authHeader.replace("Bearer ", "");
        const context = await resolveWorkspaceContext(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, token);
        if (context) {
          workspaceId = context.workspaceId || null;
          hasGitProvider = !!context.gitProvider;
          console.log(`Using workspace Git provider: ${context.gitProvider?.type}, workspace: ${workspaceId}`);
        }
      }

      if (!workspaceId || !hasGitProvider) {
        return new Response(
          JSON.stringify({
            error:
              "No Git provider configured for this workspace. Please configure GITLAB_TOKEN+GITLAB_URL or GITHUB_TOKEN in workspace secrets.",
          }),
          { status: 400, headers: { ...resolvedCorsHeaders, "Content-Type": "application/json" } },
        );
      }

      console.log("Starting full project documentation scan...");

      const { data: jobData, error: jobError } = await supabase
        .from("documentation_updates")
        .insert({
          run_date: new Date().toISOString(),
          status: "queued",
          details: [{ status: "queued", message: "Сканирование всех репозиториев поставлено в очередь..." }],
          workspace_id: workspaceId,
        })
        .select()
        .single();

      if (jobError) {
        console.error("Error creating job:", jobError);
        throw new Error("Failed to create job record");
      }

      const jobId = jobData.id;
      console.log(`Created job: ${jobId}`);

      return new Response(
        JSON.stringify({
          success: true,
          job_id: jobId,
          message: "Полное сканирование проекта запущено. Это может занять несколько часов.",
        }),
        { headers: { ...resolvedCorsHeaders, "Content-Type": "application/json" } },
      );
    } catch (error) {
      console.error("Error in full-project-documentation:", error);
      return new Response(JSON.stringify({ error: error instanceof Error ? error.message : "Unknown error" }), {
        status: 500,
        headers: { ...resolvedCorsHeaders, "Content-Type": "application/json" },
      });
    }
  };
}
