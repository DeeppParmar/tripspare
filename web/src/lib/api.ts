const API_BASE = '/api/v1';

export class ApiError extends Error {
  status: number;
  code: string;
  requestId?: string;

  constructor(status: number, code: string, message: string, requestId?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

let accessTokenMemory: string | null = null;

export function setAccessToken(token: string | null) {
  accessTokenMemory = token;
  if (typeof window !== 'undefined') {
    if (token) {
      window.localStorage.setItem('tripsphere_access', token);
    } else {
      window.localStorage.removeItem('tripsphere_access');
    }
  }
}

export function getAccessToken(): string | null {
  if (accessTokenMemory) return accessTokenMemory;
  if (typeof window !== 'undefined') {
    accessTokenMemory = window.localStorage.getItem('tripsphere_access');
  }
  return accessTokenMemory;
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { idempotencyKey?: string } = {}
): Promise<T> {
  const headers = new Headers(options.headers);
  if (!headers.has('content-type') && options.body) {
    headers.set('content-type', 'application/json');
  }
  const token = getAccessToken();
  if (token && !headers.has('authorization')) {
    headers.set('authorization', `Bearer ${token}`);
  }
  if (options.idempotencyKey) {
    headers.set('idempotency-key', options.idempotencyKey);
  }

  const resp = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
    credentials: 'include',
  });

  const json = (await resp.json().catch(() => ({}))) as {
    requestId?: string;
    data?: T;
    error?: { code?: string; message?: string };
  };

  if (!resp.ok) {
    throw new ApiError(
      resp.status,
      json.error?.code ?? 'REQUEST_FAILED',
      json.error?.message ?? `Request failed (${resp.status})`,
      json.requestId
    );
  }
  return (json.data ?? json) as T;
}
