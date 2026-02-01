
# План: Автоматическое обновление токенов

## Проблема

Когда access token истекает (через 4 часа), API возвращает 401/403, но клиент:
1. **НЕ пытается обновить токен** через `/auth/refresh`
2. Сразу очищает токены и редиректит на `/auth`
3. Пользователь вынужден логиниться заново

## Текущий flow (сломанный)

```text
Запрос → 401 Unauthorized → clearAuthTokens() → Редирект на /auth → Пользователь выкинут
```

## Ожидаемый flow (правильный)

```text
Запрос → 401 Unauthorized → /auth/refresh с refresh_token → Новые токены → Повтор запроса → Успех
                              ↓
                         Если refresh тоже 401 → clearAuthTokens() → Редирект на /auth
```

---

## Изменения

### Файл: `src/integrations/api/client.ts`

#### 1. Добавить функцию обновления токенов

```typescript
let isRefreshing = false;
let refreshPromise: Promise<boolean> | null = null;

const tryRefreshToken = async (): Promise<boolean> => {
  // Prevent multiple simultaneous refresh attempts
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
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
```

#### 2. Обновить функцию `request` для автоматического обновления токенов

```typescript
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

  // Handle 401/403 - try to refresh token and retry
  if ((response.status === 401 || response.status === 403) && !isRetry) {
    const refreshed = await tryRefreshToken();
    if (refreshed) {
      // Retry the original request with new token
      return request<T>(method, path, body, options, true);
    }
    // Refresh failed - clear tokens and redirect
    clearAuthTokens();
    window.location.href = '/auth';
    throw new Error('Session expired');
  }

  // If retry also failed with 401/403, give up
  if (response.status === 401 || response.status === 403) {
    clearAuthTokens();
    window.location.href = '/auth';
    throw new Error('Session expired');
  }

  if (response.status === 204) {
    return null as T;
  }

  return parseResponse<T>(response);
};
```

#### 3. Добавить проверку истечения токена (опционально, для предотвращения лишних запросов)

```typescript
export const isTokenExpired = (): boolean => {
  const payload = parseAccessToken();
  if (!payload?.exp) return true;
  
  // Add 30 second buffer
  return Date.now() >= (payload.exp * 1000) - 30000;
};
```

---

## Дополнительные улучшения

### Файл: `src/context/AuthContext.tsx`

Добавить периодическую проверку и проактивное обновление токена:

```typescript
useEffect(() => {
  const checkAndRefreshToken = async () => {
    const payload = parseAccessToken();
    if (!payload?.exp) return;
    
    // If token expires in less than 5 minutes, refresh proactively
    const expiresIn = payload.exp * 1000 - Date.now();
    if (expiresIn < 5 * 60 * 1000 && expiresIn > 0) {
      try {
        const refreshToken = getRefreshToken();
        if (refreshToken) {
          const response = await api.post<TokenPair>('/auth/refresh', { 
            refresh_token: refreshToken 
          });
          setAuthTokens(response.access_token, response.refresh_token);
          syncUserFromStorage();
        }
      } catch (error) {
        console.error('Failed to refresh token:', error);
      }
    }
  };

  // Check every minute
  const interval = setInterval(checkAndRefreshToken, 60 * 1000);
  return () => clearInterval(interval);
}, [syncUserFromStorage]);
```

---

## Сводка изменений

| Файл | Изменение |
|------|-----------|
| `src/integrations/api/client.ts` | Добавить `tryRefreshToken()` для автоматического обновления токенов |
| `src/integrations/api/client.ts` | Обновить `request()` для retry при 401/403 после refresh |
| `src/integrations/api/client.ts` | Добавить `isTokenExpired()` для проверки срока токена |
| `src/context/AuthContext.tsx` | Добавить проактивное обновление токена за 5 минут до истечения |

---

## Результат

После изменений:
- При истечении access token (каждые 4 часа) токен автоматически обновляется
- Пользователь остаётся залогиненным до истечения refresh token (300 дней)
- Редирект на `/auth` происходит только если refresh token тоже истёк
- Проактивное обновление предотвращает прерывание работы пользователя
