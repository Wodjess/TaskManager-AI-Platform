import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { 
  getWorkspaceContextFromToken, 
  fetchCommitDiff,
  fetchFileContent,
  decodeBase64Utf8 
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
    const { repo, commitSha, branch } = await req.json();

    if (!repo || !commitSha) {
      return new Response(
        JSON.stringify({ error: 'Repository and commit SHA are required' }),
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

    console.log(`Fetching commit files for ${repo}@${commitSha} from ${ctx.gitProvider.type}`);

    const provider = ctx.gitProvider;
    const isGitLab = provider.type === 'gitlab';
    const encodedRepo = isGitLab ? encodeURIComponent(repo) : repo;

    // Fetch commit details
    let commitInfo: any = {};
    if (isGitLab) {
      const commitResp = await fetch(
        `${provider.baseUrl}/api/v4/projects/${encodedRepo}/repository/commits/${commitSha}`,
        {
          headers: {
            'PRIVATE-TOKEN': provider.token,
            'Content-Type': 'application/json',
          },
        }
      );
      if (commitResp.ok) {
        commitInfo = await commitResp.json();
      }
    } else {
      const commitResp = await fetch(
        `${provider.baseUrl}/repos/${repo}/commits/${commitSha}`,
        {
          headers: {
            'Authorization': `Bearer ${provider.token}`,
            'Accept': 'application/vnd.github.v3+json',
            'User-Agent': 'Task-Manager',
          },
        }
      );
      if (commitResp.ok) {
        const data = await commitResp.json();
        commitInfo = {
          message: data.commit?.message,
          author_name: data.commit?.author?.name,
          authored_date: data.commit?.author?.date,
          web_url: data.html_url,
        };
      }
    }

    // Fetch diff
    const diffs = await fetchCommitDiff(provider, repo, commitSha);

    // Fetch file contents
    const files = await Promise.all(
      diffs.map(async (diff: any) => {
        const filename = isGitLab ? (diff.new_path || diff.old_path) : diff.filename;
        const isDeleted = isGitLab ? diff.deleted_file : diff.status === 'removed';
        const isAdded = isGitLab ? diff.new_file : diff.status === 'added';

        if (isDeleted) {
          return {
            filename,
            status: 'removed',
            content: null,
            additions: 0,
            deletions: isGitLab ? 
              (diff.diff?.split('\n').filter((l: string) => l.startsWith('-')).length || 0) : 
              (diff.deletions || 0),
            patch: isGitLab ? diff.diff : diff.patch,
          };
        }

        // Fetch full file content
        const content = await fetchFileContent(provider, repo, filename, commitSha);

        return {
          filename,
          status: isAdded ? 'added' : 'modified',
          content,
          additions: isGitLab ? 
            (diff.diff?.split('\n').filter((l: string) => l.startsWith('+')).length || 0) : 
            (diff.additions || 0),
          deletions: isGitLab ? 
            (diff.diff?.split('\n').filter((l: string) => l.startsWith('-')).length || 0) : 
            (diff.deletions || 0),
          patch: isGitLab ? diff.diff : diff.patch,
        };
      })
    );

    // Fetch build_and_run.sh if exists
    let buildScript: string | null = null;
    try {
      buildScript = await fetchFileContent(provider, repo, 'build_and_run.sh', branch || 'main');
    } catch {
      // File doesn't exist, that's ok
    }

    return new Response(
      JSON.stringify({
        files,
        commit: {
          sha: commitSha,
          message: commitInfo.message || '',
          author: commitInfo.author_name || '',
          date: commitInfo.authored_date || '',
          url: commitInfo.web_url || '',
          branch: branch || 'unknown',
        },
        buildScript,
        provider: provider.type,
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Error in get-commit-files:', error);
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});