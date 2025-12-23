/**
 * Workspace Utilities for Edge Functions
 * Handles fetching workspace secrets and determining git provider
 * Priority: GitLab > GitHub (if both available, use GitLab)
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.56.0";

// CORS configuration - defaults to restrictive, can be overridden via ALLOWED_ORIGINS env var
const DEFAULT_ALLOWED_ORIGINS = [
  'https://swifttask.ru',
  'https://www.swifttask.ru',
];

/**
 * Get dynamic CORS headers based on request origin
 */
export function getCorsHeaders(req: Request): Record<string, string> {
  const allowedOrigins = Deno.env.get('ALLOWED_ORIGINS')?.split(',') || DEFAULT_ALLOWED_ORIGINS;
  const origin = req.headers.get('Origin') || '';
  const allowedOrigin = allowedOrigins.includes(origin) ? origin : allowedOrigins[0];
  
  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  };
}

export interface WorkspaceSecrets {
  GITLAB_TOKEN?: string;
  GITLAB_URL?: string;
  GITHUB_TOKEN?: string;
  OPENAI_KEY?: string;
  DEEPSEEK_API_KEY?: string;
}

export interface GitProvider {
  type: 'gitlab' | 'github';
  token: string;
  baseUrl: string;
}

export interface WorkspaceContext {
  workspaceId: string;
  secrets: WorkspaceSecrets;
  gitProvider: GitProvider | null;
}

/**
 * Get workspace ID for a user
 */
export async function getUserWorkspaceId(
  supabaseUrl: string,
  supabaseKey: string,
  userId: string
): Promise<string | null> {
  try {
    const response = await fetch(
      `${supabaseUrl}/rest/v1/workspace_members?user_id=eq.${userId}&select=workspace_id&limit=1`,
      {
        headers: {
          Authorization: `Bearer ${supabaseKey}`,
          apikey: supabaseKey,
          'Content-Type': 'application/json',
        },
      }
    );

    if (!response.ok) {
      console.error('Failed to fetch user workspace:', response.status);
      return null;
    }

    const data = await response.json();
    return data[0]?.workspace_id || null;
  } catch (error) {
    console.error('Error fetching user workspace:', error);
    return null;
  }
}

/**
 * Fetch workspace secrets from database
 */
export async function getWorkspaceSecrets(
  supabaseUrl: string,
  supabaseKey: string,
  workspaceId: string
): Promise<WorkspaceSecrets> {
  try {
    const response = await fetch(
      `${supabaseUrl}/rest/v1/workspace_secrets?workspace_id=eq.${workspaceId}&select=secret_key,secret_value`,
      {
        headers: {
          Authorization: `Bearer ${supabaseKey}`,
          apikey: supabaseKey,
          'Content-Type': 'application/json',
        },
      }
    );

    if (!response.ok) {
      console.error('Failed to fetch workspace secrets:', response.status);
      return {};
    }

    const data = await response.json();
    const secrets: WorkspaceSecrets = {};

    for (const item of data) {
      if (item.secret_key === 'GITLAB_TOKEN') secrets.GITLAB_TOKEN = item.secret_value;
      if (item.secret_key === 'GITLAB_URL') secrets.GITLAB_URL = item.secret_value;
      if (item.secret_key === 'GITHUB_TOKEN') secrets.GITHUB_TOKEN = item.secret_value;
      if (item.secret_key === 'OPENAI_KEY') secrets.OPENAI_KEY = item.secret_value;
      if (item.secret_key === 'DEEPSEEK_API_KEY') secrets.DEEPSEEK_API_KEY = item.secret_value;
    }

    return secrets;
  } catch (error) {
    console.error('Error fetching workspace secrets:', error);
    return {};
  }
}

/**
 * Determine git provider based on available secrets
 * Priority: GitLab > GitHub
 */
export function determineGitProvider(secrets: WorkspaceSecrets): GitProvider | null {
  // Priority 1: GitLab (if GITLAB_TOKEN + GITLAB_URL available)
  if (secrets.GITLAB_TOKEN && secrets.GITLAB_URL) {
    return {
      type: 'gitlab',
      token: secrets.GITLAB_TOKEN,
      baseUrl: secrets.GITLAB_URL,
    };
  }

  // Priority 2: GitHub (if GITHUB_TOKEN available)
  if (secrets.GITHUB_TOKEN) {
    return {
      type: 'github',
      token: secrets.GITHUB_TOKEN,
      baseUrl: 'https://api.github.com',
    };
  }

  return null;
}

/**
 * Get full workspace context including secrets and git provider
 */
export async function getWorkspaceContext(
  supabaseUrl: string,
  supabaseKey: string,
  workspaceId: string
): Promise<WorkspaceContext> {
  const secrets = await getWorkspaceSecrets(supabaseUrl, supabaseKey, workspaceId);
  const gitProvider = determineGitProvider(secrets);

  return {
    workspaceId,
    secrets,
    gitProvider,
  };
}

/**
 * Get workspace context from user's JWT token
 */
export async function getWorkspaceContextFromToken(
  supabaseUrl: string,
  supabaseKey: string,
  token: string
): Promise<WorkspaceContext | null> {
  try {
    const supabase = createClient(supabaseUrl, supabaseKey);
    const { data: { user }, error } = await supabase.auth.getUser(token);

    if (error || !user) {
      console.error('Failed to get user from token:', error);
      return null;
    }

    const workspaceId = await getUserWorkspaceId(supabaseUrl, supabaseKey, user.id);
    if (!workspaceId) {
      console.error('User has no workspace');
      return null;
    }

    return getWorkspaceContext(supabaseUrl, supabaseKey, workspaceId);
  } catch (error) {
    console.error('Error getting workspace context from token:', error);
    return null;
  }
}

/**
 * Check if user is super admin (for global functions)
 */
export async function isSuperAdmin(
  supabaseUrl: string,
  supabaseKey: string,
  userId: string
): Promise<boolean> {
  try {
    const response = await fetch(
      `${supabaseUrl}/rest/v1/user_roles?user_id=eq.${userId}&role=eq.super_admin&select=id&limit=1`,
      {
        headers: {
          Authorization: `Bearer ${supabaseKey}`,
          apikey: supabaseKey,
          'Content-Type': 'application/json',
        },
      }
    );

    if (!response.ok) return false;
    const data = await response.json();
    return data.length > 0;
  } catch {
    return false;
  }
}

/**
 * UTF-8 safe base64 decoding (for GitLab file content)
 */
export function decodeBase64Utf8(b64: string): string {
  try {
    const binary = atob(b64.replace(/\n/g, ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8').decode(bytes);
  } catch (e) {
    console.error('Base64 decode error:', e);
    return '';
  }
}

// ============= GIT API HELPERS =============

export interface GitRepo {
  name: string;
  full_name: string;
  description: string | null;
  default_branch: string;
  visibility?: string;
  last_activity_at?: string;
}

export interface GitBranch {
  name: string;
  sha: string;
}

export interface GitCommit {
  sha: string;
  message: string;
  author: string;
  date: string;
  url?: string;
}

/**
 * Fetch repositories from git provider
 */
export async function fetchRepos(provider: GitProvider): Promise<GitRepo[]> {
  if (provider.type === 'gitlab') {
    const response = await fetch(
      `${provider.baseUrl}/api/v4/projects?min_access_level=10&per_page=100&order_by=last_activity_at`,
      {
        headers: {
          'PRIVATE-TOKEN': provider.token,
          'Content-Type': 'application/json',
        },
      }
    );

    if (!response.ok) {
      throw new Error(`GitLab API error: ${response.status}`);
    }

    const projects = await response.json();
    return projects.map((p: any) => ({
      name: p.name,
      full_name: p.path_with_namespace,
      description: p.description,
      default_branch: p.default_branch,
      visibility: p.visibility,
      last_activity_at: p.last_activity_at,
    }));
  } else {
    // GitHub
    const response = await fetch(
      `${provider.baseUrl}/user/repos?per_page=100&sort=updated`,
      {
        headers: {
          'Authorization': `Bearer ${provider.token}`,
          'Accept': 'application/vnd.github.v3+json',
          'User-Agent': 'Task-Manager',
        },
      }
    );

    if (!response.ok) {
      throw new Error(`GitHub API error: ${response.status}`);
    }

    const repos = await response.json();
    return repos.map((r: any) => ({
      name: r.name,
      full_name: r.full_name,
      description: r.description,
      default_branch: r.default_branch || 'main',
      visibility: r.visibility,
      last_activity_at: r.updated_at,
    }));
  }
}

/**
 * Fetch branches from git provider
 */
export async function fetchBranches(provider: GitProvider, repo: string): Promise<GitBranch[]> {
  if (provider.type === 'gitlab') {
    const encodedRepo = encodeURIComponent(repo);
    const response = await fetch(
      `${provider.baseUrl}/api/v4/projects/${encodedRepo}/repository/branches?per_page=100`,
      {
        headers: {
          'PRIVATE-TOKEN': provider.token,
          'Content-Type': 'application/json',
        },
      }
    );

    if (!response.ok) {
      throw new Error(`GitLab API error: ${response.status}`);
    }

    const branches = await response.json();
    return branches.map((b: any) => ({
      name: b.name,
      sha: b.commit?.id || '',
    }));
  } else {
    // GitHub
    const response = await fetch(
      `${provider.baseUrl}/repos/${repo}/branches?per_page=100`,
      {
        headers: {
          'Authorization': `Bearer ${provider.token}`,
          'Accept': 'application/vnd.github.v3+json',
          'User-Agent': 'Task-Manager',
        },
      }
    );

    if (!response.ok) {
      throw new Error(`GitHub API error: ${response.status}`);
    }

    const branches = await response.json();
    return branches.map((b: any) => ({
      name: b.name,
      sha: b.commit?.sha || '',
    }));
  }
}

/**
 * Fetch commits from git provider
 */
export async function fetchCommits(
  provider: GitProvider,
  repo: string,
  branch: string,
  options?: { author?: string; since?: string; perPage?: number }
): Promise<GitCommit[]> {
  const perPage = options?.perPage || 20;

  if (provider.type === 'gitlab') {
    const encodedRepo = encodeURIComponent(repo);
    let url = `${provider.baseUrl}/api/v4/projects/${encodedRepo}/repository/commits?ref_name=${encodeURIComponent(branch)}&per_page=${perPage}`;
    if (options?.since) url += `&since=${options.since}`;

    const response = await fetch(url, {
      headers: {
        'PRIVATE-TOKEN': provider.token,
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok) {
      throw new Error(`GitLab API error: ${response.status}`);
    }

    const commits = await response.json();
    return commits.map((c: any) => ({
      sha: c.id,
      message: c.message,
      author: c.author_name,
      date: c.authored_date,
    }));
  } else {
    // GitHub
    let url = `${provider.baseUrl}/repos/${repo}/commits?sha=${encodeURIComponent(branch)}&per_page=${perPage}`;
    if (options?.author) url += `&author=${options.author}`;
    if (options?.since) url += `&since=${options.since}`;

    const response = await fetch(url, {
      headers: {
        'Authorization': `Bearer ${provider.token}`,
        'Accept': 'application/vnd.github.v3+json',
        'User-Agent': 'Task-Manager',
      },
    });

    if (!response.ok) {
      throw new Error(`GitHub API error: ${response.status}`);
    }

    const commits = await response.json();
    return commits.map((c: any) => ({
      sha: c.sha,
      message: c.commit?.message || '',
      author: c.commit?.author?.name || '',
      date: c.commit?.author?.date || '',
      url: c.html_url,
    }));
  }
}

/**
 * Fetch commit diff from git provider
 */
export async function fetchCommitDiff(
  provider: GitProvider,
  repo: string,
  commitSha: string
): Promise<any[]> {
  if (provider.type === 'gitlab') {
    const encodedRepo = encodeURIComponent(repo);
    const response = await fetch(
      `${provider.baseUrl}/api/v4/projects/${encodedRepo}/repository/commits/${commitSha}/diff`,
      {
        headers: {
          'PRIVATE-TOKEN': provider.token,
          'Content-Type': 'application/json',
        },
      }
    );

    if (!response.ok) {
      throw new Error(`GitLab API error: ${response.status}`);
    }

    return response.json();
  } else {
    // GitHub - returns full commit with files
    const response = await fetch(
      `${provider.baseUrl}/repos/${repo}/commits/${commitSha}`,
      {
        headers: {
          'Authorization': `Bearer ${provider.token}`,
          'Accept': 'application/vnd.github.v3+json',
          'User-Agent': 'Task-Manager',
        },
      }
    );

    if (!response.ok) {
      throw new Error(`GitHub API error: ${response.status}`);
    }

    const data = await response.json();
    return data.files || [];
  }
}

/**
 * Fetch file content from git provider
 */
export async function fetchFileContent(
  provider: GitProvider,
  repo: string,
  filePath: string,
  ref: string
): Promise<string | null> {
  if (provider.type === 'gitlab') {
    const encodedRepo = encodeURIComponent(repo);
    const encodedPath = encodeURIComponent(filePath);
    const response = await fetch(
      `${provider.baseUrl}/api/v4/projects/${encodedRepo}/repository/files/${encodedPath}?ref=${ref}`,
      {
        headers: {
          'PRIVATE-TOKEN': provider.token,
          'Content-Type': 'application/json',
        },
      }
    );

    if (!response.ok) return null;

    const data = await response.json();
    return decodeBase64Utf8(data.content || '');
  } else {
    // GitHub
    const encodedPath = encodeURIComponent(filePath);
    const response = await fetch(
      `${provider.baseUrl}/repos/${repo}/contents/${encodedPath}?ref=${ref}`,
      {
        headers: {
          'Authorization': `Bearer ${provider.token}`,
          'Accept': 'application/vnd.github.v3+json',
          'User-Agent': 'Task-Manager',
        },
      }
    );

    if (!response.ok) return null;

    const data = await response.json();
    if (data.content && data.encoding === 'base64') {
      return decodeBase64Utf8(data.content);
    }
    return null;
  }
}
