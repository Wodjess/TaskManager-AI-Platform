export interface ApiError extends Error {
  status?: number;
  details?: unknown;
}

export interface AccessTokenPayload {
  sub: string;
  role?: string;
  workspace_id?: string;
  is_super_admin?: boolean;
  exp?: number;
}

const RAW_API_URL = import.meta.env.VITE_API_URL || 'https://dev.swifttask.ru/api/v1';
const API_URL = RAW_API_URL.replace(/^['"]+|['"]+$/g, '');
const ACCESS_TOKEN_KEY = 'access_token';
const REFRESH_TOKEN_KEY = 'refresh_token';

export const getAccessToken = (): string | null => {
  return localStorage.getItem(ACCESS_TOKEN_KEY);
};

export const getRefreshToken = (): string | null => {
  return localStorage.getItem(REFRESH_TOKEN_KEY);
};

export const setAuthTokens = (accessToken: string, refreshToken: string) => {
  localStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
  localStorage.setItem(REFRESH_TOKEN_KEY, refreshToken);
};

export const clearAuthTokens = () => {
  localStorage.removeItem(ACCESS_TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
};

export const parseAccessToken = (): AccessTokenPayload | null => {
  const token = getAccessToken();
  if (!token) return null;

  try {
    const [, payload] = token.split('.');
    if (!payload) return null;
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
    const decoded = JSON.parse(atob(padded));
    return decoded as AccessTokenPayload;
  } catch (error) {
    console.error('Failed to parse access token:', error);
    return null;
  }
};

const buildHeaders = (extraHeaders?: HeadersInit, hasBody?: boolean) => {
  const headers = new Headers(extraHeaders);
  if (hasBody && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const token = getAccessToken();
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  return headers;
};

const parseResponse = async <T>(response: Response): Promise<T> => {
  const contentType = response.headers.get('content-type');
  const isJson = contentType?.includes('application/json');
  const payload = isJson ? await response.json() : await response.text();

  if (!response.ok) {
    const message =
      typeof payload === 'string'
        ? payload
        : payload?.detail || payload?.message || 'Request failed';
    const error = new Error(message) as ApiError;
    error.status = response.status;
    error.details = payload;
    throw error;
  }

  return payload as T;
};

const request = async <T>(
  method: string,
  path: string,
  body?: unknown,
  options?: { headers?: HeadersInit }
): Promise<T> => {
  const hasBody = body !== undefined && body !== null;
  const response = await fetch(`${API_URL}${path}`, {
    method,
    headers: buildHeaders(options?.headers, hasBody),
    body: hasBody ? JSON.stringify(body) : undefined,
  });

  if (response.status === 401) {
    clearAuthTokens();
    window.location.href = '/auth';
    throw new Error('Unauthorized');
  }

  if (response.status === 204) {
    return null as T;
  }

  return parseResponse<T>(response);
};

export const api = {
  get: <T>(path: string, options?: { headers?: HeadersInit }) =>
    request<T>('GET', path, undefined, options),
  post: <T>(path: string, body?: unknown, options?: { headers?: HeadersInit }) =>
    request<T>('POST', path, body, options),
  patch: <T>(path: string, body?: unknown, options?: { headers?: HeadersInit }) =>
    request<T>('PATCH', path, body, options),
  delete: <T>(path: string, body?: unknown, options?: { headers?: HeadersInit }) =>
    request<T>('DELETE', path, body, options),
};
