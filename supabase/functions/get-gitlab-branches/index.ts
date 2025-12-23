import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { 
  getWorkspaceContextFromToken, 
  fetchBranches 
} from "../_shared/workspace-utils.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { repo } = await req.json();

    if (!repo) {
      return new Response(
        JSON.stringify({ error: 'Repository name is required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return new Response(
        JSON.stringify({ error: 'Unauthorized' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const token = authHeader.replace('Bearer ', '');
    const ctx = await getWorkspaceContextFromToken(supabaseUrl, supabaseServiceKey, token);

    if (!ctx) {
      return new Response(
        JSON.stringify({ error: 'No workspace found for user' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (!ctx.gitProvider) {
      return new Response(
        JSON.stringify({ error: 'No git provider configured for workspace' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log(`Fetching branches for ${repo} from ${ctx.gitProvider.type}`);

    const branches = await fetchBranches(ctx.gitProvider, repo);

    console.log(`Found ${branches.length} branches`);

    return new Response(
      JSON.stringify({ branches, provider: ctx.gitProvider.type }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Error in get-gitlab-branches:', error);
    
    let errorMessage = error instanceof Error ? error.message : 'Unknown error';
    let status = 500;

    if (errorMessage.includes('404')) {
      errorMessage = 'Repository not found';
      status = 404;
    }

    return new Response(
      JSON.stringify({ error: errorMessage }),
      { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});