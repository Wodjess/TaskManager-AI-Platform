/**
 * Workspace Utilities for Edge Functions
 * Handles fetching workspace secrets and determining git provider
 * Priority: GitLab > GitHub (if both available, use GitLab)
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.56.0";
import type { GitProvider, WorkspaceSecrets } from "./services/git/index.ts";
import {
  determineGitProvider,
  fetchBranches,
  fetchCommitDiff,
  fetchCommits,
  fetchFileContent,
  fetchRepos,
  type GitBranch,
  type GitCommit,
  type GitRepo,
} from "./services/git/index.ts";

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

export type { GitBranch, GitCommit, GitProvider, GitRepo, WorkspaceSecrets };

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

export { determineGitProvider, fetchBranches, fetchCommitDiff, fetchCommits, fetchFileContent, fetchRepos };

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
