const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ||
  import.meta.env.VITE_API_URL) as string | undefined;

if (!API_BASE_URL) {
  // eslint-disable-next-line no-console
  console.warn(
    '[apiClient] VITE_API_BASE_URL (or legacy VITE_API_URL) is not set; requests may fail.',
  );
}

const buildUrl = (path: string) => {
  if (path.startsWith('http://') || path.startsWith('https://')) {
    return path;
  }
  const base = API_BASE_URL?.replace(/\/$/, '') ?? '';
  const suffix = path.startsWith('/') ? path : `/${path}`;
  return `${base}${suffix}`;
};

type ApiOptions = Omit<RequestInit, 'body'> & {
  body?: unknown;
};

export class ApiError extends Error {
  status: number;
  details?: unknown;

  constructor(message: string, status: number, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const apiRequest = async <T>(path: string, options: ApiOptions = {}): Promise<T> => {
  const { body, headers, ...rest } = options;
  const response = await fetch(buildUrl(path), {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    ...rest,
  });

  if (!response.ok) {
    let details: unknown;
    try {
      details = await response.json();
    } catch {
      details = await response.text();
    }
    throw new ApiError(`API request failed (${response.status})`, response.status, details);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return response.json() as Promise<T>;
};

export const apiGet = async <T>(path: string, options: ApiOptions = {}): Promise<T> => {
  return apiRequest<T>(path, { ...options, method: 'GET' });
};

export const apiPost = async <T>(path: string, body?: unknown, options: ApiOptions = {}): Promise<T> => {
  return apiRequest<T>(path, { ...options, method: 'POST', body });
};
