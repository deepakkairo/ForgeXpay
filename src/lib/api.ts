import { auth } from './firebase.ts';

let appSessionToken: string | null = null;

export function setAppSessionToken(token: string | null): void {
  appSessionToken = token;
}

export function getAppSessionToken(): string | null {
  return appSessionToken;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function apiRequest<T = unknown>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    body?: unknown;
    headers?: Record<string, string>;
    forceRefreshToken?: boolean;
  } = {}
): Promise<T> {
  const user = auth.currentUser;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };

  if (user) {
    const token = await user.getIdToken(Boolean(options.forceRefreshToken));
    headers.Authorization = `Bearer ${token}`;
  } else if (appSessionToken) {
    headers.Authorization = `Bearer ${appSessionToken}`;
  }

  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method: options.method || 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new ApiError(
      'Unable to reach backend API server.',
      503,
      'NETWORK_ERROR'
    );
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new ApiError(
      'Backend API endpoint is unavailable on this static hosting environment.',
      res.status === 200 ? 404 : res.status,
      'STATIC_HOST_NO_API'
    );
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(
      data.error || `Request failed with status ${res.status}`,
      res.status,
      data.code
    );
  }
  return data as T;
}

export function createIdempotencyKey(prefix = 'pay'): string {
  const rand =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${rand}`;
}
