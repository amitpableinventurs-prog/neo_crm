/** Low-level HTTP client for the self-hosted PostgreSQL backend (/api/auth, /api/db). */

const TOKEN_STORAGE_KEY = 'neonage_local_auth_token';

export function getStoredToken(): string {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token);
    else localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // Storage unavailable (private mode): the session lasts for this page only.
  }
}

export class BackendError extends Error {
  constructor(
    public code: string,
    message: string,
    public status: number
  ) {
    super(message);
    this.name = 'FirebaseError';
  }
}

let unauthorizedHandler: (() => void) | null = null;
export function onUnauthorized(handler: () => void): void {
  unauthorizedHandler = handler;
}

export async function apiPost<T>(path: string, body: unknown, opts: { auth?: boolean } = {}): Promise<T> {
  return apiRequest<T>('POST', path, body, opts);
}

export async function apiGet<T>(path: string, opts: { auth?: boolean } = {}): Promise<T> {
  return apiRequest<T>('GET', path, undefined, opts);
}

async function apiRequest<T>(
  method: 'GET' | 'POST',
  path: string,
  body: unknown,
  opts: { auth?: boolean }
): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const token = getStoredToken();
  if (opts.auth !== false && token) headers.Authorization = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    throw new BackendError('unavailable', err instanceof Error ? err.message : 'Network error.', 0);
  }

  let json: Record<string, unknown> = {};
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    json = {};
  }

  if (!res.ok) {
    const code = String(json.code || (res.status === 401 ? 'unauthenticated' : res.status === 403 ? 'permission-denied' : 'unknown'));
    if (res.status === 401 && opts.auth !== false && token && path.startsWith('/api/db')) {
      unauthorizedHandler?.();
    }
    throw new BackendError(code, String(json.error || `Request failed (${res.status}).`), res.status);
  }
  return json as T;
}
