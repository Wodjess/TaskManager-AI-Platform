export interface WorkspaceSecrets {
  GITLAB_TOKEN?: string;
  GITLAB_URL?: string;
  GITHUB_TOKEN?: string;
  OPENAI_KEY?: string;
  DEEPSEEK_API_KEY?: string;
}

export interface GitProvider {
  type: "gitlab" | "github";
  token: string;
  baseUrl: string;
}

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
 * Determine git provider based on available secrets
 * Priority: GitLab > GitHub
 */
export function determineGitProvider(secrets: WorkspaceSecrets): GitProvider | null {
  if (secrets.GITLAB_TOKEN && secrets.GITLAB_URL) {
    return {
      type: "gitlab",
      token: secrets.GITLAB_TOKEN,
      baseUrl: secrets.GITLAB_URL,
    };
  }

  if (secrets.GITHUB_TOKEN) {
    return {
      type: "github",
      token: secrets.GITHUB_TOKEN,
      baseUrl: "https://api.github.com",
    };
  }

  return null;
}

/**
 * UTF-8 safe base64 decoding (for GitLab file content)
 */
export function decodeBase64Utf8(b64: string): string {
  try {
    const binary = atob(b64.replace(/\n/g, ""));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8").decode(bytes);
  } catch (e) {
    console.error("Base64 decode error:", e);
    return "";
  }
}

/**
 * Fetch repositories from git provider
 */
export async function fetchRepos(provider: GitProvider): Promise<GitRepo[]> {
  if (provider.type === "gitlab") {
    const response = await fetch(
      `${provider.baseUrl}/api/v4/projects?min_access_level=10&per_page=100&order_by=last_activity_at`,
      {
        headers: {
          "PRIVATE-TOKEN": provider.token,
          "Content-Type": "application/json",
        },
      },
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
  }

  const response = await fetch(
    `${provider.baseUrl}/user/repos?per_page=100&sort=updated`,
    {
      headers: {
        Authorization: `Bearer ${provider.token}`,
        Accept: "application/vnd.github.v3+json",
        "User-Agent": "Task-Manager",
      },
    },
  );

  if (!response.ok) {
    throw new Error(`GitHub API error: ${response.status}`);
  }

  const repos = await response.json();
  return repos.map((r: any) => ({
    name: r.name,
    full_name: r.full_name,
    description: r.description,
    default_branch: r.default_branch || "main",
    visibility: r.visibility,
    last_activity_at: r.updated_at,
  }));
}

/**
 * Fetch branches from git provider
 */
export async function fetchBranches(provider: GitProvider, repo: string): Promise<GitBranch[]> {
  if (provider.type === "gitlab") {
    const encodedRepo = encodeURIComponent(repo);
    const response = await fetch(
      `${provider.baseUrl}/api/v4/projects/${encodedRepo}/repository/branches?per_page=100`,
      {
        headers: {
          "PRIVATE-TOKEN": provider.token,
          "Content-Type": "application/json",
        },
      },
    );

    if (!response.ok) {
      throw new Error(`GitLab API error: ${response.status}`);
    }

    const branches = await response.json();
    return branches.map((b: any) => ({
      name: b.name,
      sha: b.commit?.id || "",
    }));
  }

  const response = await fetch(
    `${provider.baseUrl}/repos/${repo}/branches?per_page=100`,
    {
      headers: {
        Authorization: `Bearer ${provider.token}`,
        Accept: "application/vnd.github.v3+json",
        "User-Agent": "Task-Manager",
      },
    },
  );

  if (!response.ok) {
    throw new Error(`GitHub API error: ${response.status}`);
  }

  const branches = await response.json();
  return branches.map((b: any) => ({
    name: b.name,
    sha: b.commit?.sha || "",
  }));
}

/**
 * Fetch commits from git provider
 */
export async function fetchCommits(
  provider: GitProvider,
  repo: string,
  branch: string,
  options?: { author?: string; since?: string; perPage?: number },
): Promise<GitCommit[]> {
  const perPage = options?.perPage || 20;

  if (provider.type === "gitlab") {
    const encodedRepo = encodeURIComponent(repo);
    let url = `${provider.baseUrl}/api/v4/projects/${encodedRepo}/repository/commits?ref_name=${encodeURIComponent(branch)}&per_page=${perPage}`;
    if (options?.since) url += `&since=${options.since}`;

    const response = await fetch(url, {
      headers: {
        "PRIVATE-TOKEN": provider.token,
        "Content-Type": "application/json",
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
  }

  let url = `${provider.baseUrl}/repos/${repo}/commits?sha=${encodeURIComponent(branch)}&per_page=${perPage}`;
  if (options?.author) url += `&author=${options.author}`;
  if (options?.since) url += `&since=${options.since}`;

  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${provider.token}`,
      Accept: "application/vnd.github.v3+json",
      "User-Agent": "Task-Manager",
    },
  });

  if (!response.ok) {
    throw new Error(`GitHub API error: ${response.status}`);
  }

  const commits = await response.json();
  return commits.map((c: any) => ({
    sha: c.sha,
    message: c.commit?.message || "",
    author: c.commit?.author?.name || "",
    date: c.commit?.author?.date || "",
    url: c.html_url,
  }));
}

/**
 * Fetch commit diff from git provider
 */
export async function fetchCommitDiff(
  provider: GitProvider,
  repo: string,
  commitSha: string,
): Promise<any[]> {
  if (provider.type === "gitlab") {
    const encodedRepo = encodeURIComponent(repo);
    const response = await fetch(
      `${provider.baseUrl}/api/v4/projects/${encodedRepo}/repository/commits/${commitSha}/diff`,
      {
        headers: {
          "PRIVATE-TOKEN": provider.token,
          "Content-Type": "application/json",
        },
      },
    );

    if (!response.ok) {
      throw new Error(`GitLab API error: ${response.status}`);
    }

    return response.json();
  }

  const response = await fetch(
    `${provider.baseUrl}/repos/${repo}/commits/${commitSha}`,
    {
      headers: {
        Authorization: `Bearer ${provider.token}`,
        Accept: "application/vnd.github.v3+json",
        "User-Agent": "Task-Manager",
      },
    },
  );

  if (!response.ok) {
    throw new Error(`GitHub API error: ${response.status}`);
  }

  const data = await response.json();
  return data.files || [];
}

/**
 * Fetch file content from git provider
 */
export async function fetchFileContent(
  provider: GitProvider,
  repo: string,
  filePath: string,
  ref: string,
): Promise<string | null> {
  if (provider.type === "gitlab") {
    const encodedRepo = encodeURIComponent(repo);
    const encodedPath = encodeURIComponent(filePath);
    const response = await fetch(
      `${provider.baseUrl}/api/v4/projects/${encodedRepo}/repository/files/${encodedPath}?ref=${ref}`,
      {
        headers: {
          "PRIVATE-TOKEN": provider.token,
          "Content-Type": "application/json",
        },
      },
    );

    if (!response.ok) return null;

    const data = await response.json();
    return decodeBase64Utf8(data.content || "");
  }

  const encodedPath = encodeURIComponent(filePath);
  const response = await fetch(
    `${provider.baseUrl}/repos/${repo}/contents/${encodedPath}?ref=${ref}`,
    {
      headers: {
        Authorization: `Bearer ${provider.token}`,
        Accept: "application/vnd.github.v3+json",
        "User-Agent": "Task-Manager",
      },
    },
  );

  if (!response.ok) return null;

  const data = await response.json();
  if (data.content && data.encoding === "base64") {
    return decodeBase64Utf8(data.content);
  }
  return null;
}
