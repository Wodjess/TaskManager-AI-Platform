import {
  clearAuthTokens,
  getAccessToken,
  getRefreshToken,
  setAuthTokens,
} from "@/integrations/api/client";

export interface ApiError extends Error {
  status?: number;
  details?: unknown;
}

export class SessionExpiredError extends Error {
  status?: number;
  constructor(message = "Session expired") {
    super(message);
    this.name = "SessionExpiredError";
    this.status = 401;
  }
}

const RAW_API_URL = import.meta.env.VITE_API_URL || "https://dev.swifttask.ru/api/v1";
const API_URL = RAW_API_URL.replace(/^['"]+|['"]+$/g, "");

let isRefreshing = false;
let refreshPromise: Promise<boolean> | null = null;

const tryRefreshToken = async (): Promise<boolean> => {
  if (isRefreshing && refreshPromise) {
    return refreshPromise;
  }

  const refreshToken = getRefreshToken();
  if (!refreshToken) {
    return false;
  }

  isRefreshing = true;
  refreshPromise = (async () => {
    try {
      const response = await fetch(`${API_URL}/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });

      if (!response.ok) {
        return false;
      }

      const data = await response.json();
      setAuthTokens(data.access_token, data.refresh_token);
      return true;
    } catch {
      return false;
    } finally {
      isRefreshing = false;
      refreshPromise = null;
    }
  })();

  return refreshPromise;
};

const buildHeaders = (extraHeaders?: HeadersInit, hasBody?: boolean) => {
  const headers = new Headers(extraHeaders);
  if (hasBody && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const token = getAccessToken();
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  return headers;
};

const parseResponse = async <T>(response: Response): Promise<T> => {
  const contentType = response.headers.get("content-type");
  const isJson = contentType?.includes("application/json");
  const payload = isJson ? await response.json() : await response.text();

  if (!response.ok) {
    const message =
      typeof payload === "string"
        ? payload
        : payload?.detail || payload?.message || "Request failed";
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
  options?: { headers?: HeadersInit },
  isRetry = false
): Promise<T> => {
  const hasBody = body !== undefined && body !== null;
  const response = await fetch(`${API_URL}${path}`, {
    method,
    headers: buildHeaders(options?.headers, hasBody),
    body: hasBody ? JSON.stringify(body) : undefined,
  });

  if ((response.status === 401 || response.status === 403) && !isRetry) {
    const refreshed = await tryRefreshToken();
    if (refreshed) {
      return request<T>(method, path, body, options, true);
    }
    clearAuthTokens();
    throw new SessionExpiredError();
  }

  if (response.status === 401 || response.status === 403) {
    clearAuthTokens();
    throw new SessionExpiredError();
  }

  if (response.status === 204) {
    return null as T;
  }

  return parseResponse<T>(response);
};

export const mobileApi = {
  get: <T>(path: string, options?: { headers?: HeadersInit }) =>
    request<T>("GET", path, undefined, options),
  post: <T>(path: string, body?: unknown, options?: { headers?: HeadersInit }) =>
    request<T>("POST", path, body, options),
  patch: <T>(path: string, body?: unknown, options?: { headers?: HeadersInit }) =>
    request<T>("PATCH", path, body, options),
  delete: <T>(path: string, body?: unknown, options?: { headers?: HeadersInit }) =>
    request<T>("DELETE", path, body, options),
};
