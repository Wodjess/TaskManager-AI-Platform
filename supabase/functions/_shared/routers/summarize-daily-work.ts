import { runDailySummary } from "../services/summaries/daily-summary.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

export interface SummarizeDailyWorkDependencies {
  corsHeaders?: Record<string, string>;
  runDailySummary?: typeof runDailySummary;
}

export function createSummarizeDailyWorkHandler(deps: SummarizeDailyWorkDependencies = {}) {
  const resolvedCorsHeaders = deps.corsHeaders ?? corsHeaders;
  const runSummary = deps.runDailySummary ?? runDailySummary;

  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") {
      return new Response(null, { headers: resolvedCorsHeaders });
    }

    try {
      const cronSecret = req.headers.get("x-cron-secret");
      const expectedSecret = Deno.env.get("CRON_SECRET");
      const authHeader = req.headers.get("authorization");

      const isCronAuth = expectedSecret && cronSecret === expectedSecret;
      const isJwtAuth = authHeader?.startsWith("Bearer ");

      if (!isCronAuth && !isJwtAuth) {
        console.error("Unauthorized: No valid authentication provided");
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { ...resolvedCorsHeaders, "Content-Type": "application/json" },
        });
      }

      const { date, force = false, workspaceId } = await req.json();
      const targetDate = date || new Date().toISOString().split("T")[0];

      console.log(`Starting daily summary for date: ${targetDate}, force: ${force}`);

      const supabaseUrl = Deno.env.get("SUPABASE_URL");
      const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

      if (!supabaseUrl || !supabaseKey) {
        throw new Error("Missing required environment variables: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY");
      }

      if (!workspaceId) {
        throw new Error("workspaceId is required");
      }

      const { responseData, cached, updatedAt } = await runSummary({
        supabaseUrl,
        supabaseKey,
        workspaceId,
        targetDate,
        force,
      });

      return new Response(
        JSON.stringify({
          ...responseData,
          cached,
          updated_at: updatedAt,
        }),
        {
          headers: { ...resolvedCorsHeaders, "Content-Type": "application/json" },
        },
      );
    } catch (error) {
      console.error("Error in summarize-daily-work:", error);
      return new Response(
        JSON.stringify({
          error: error instanceof Error ? error.message : "Unknown error",
          details: error instanceof Error ? error.stack : undefined,
        }),
        {
          status: 500,
          headers: { ...resolvedCorsHeaders, "Content-Type": "application/json" },
        },
      );
    }
  };
}
