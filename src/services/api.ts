import type { ApiErrorBody } from '../../shared/types';
import { errorText } from '../lib/i18n';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(errorText(code));
    this.name = 'ApiError';
  }
}

let sessionToken: string | null = null;
let refreshSession: (() => Promise<boolean>) | null = null;

export function setSessionToken(token: string | null): void {
  sessionToken = token;
}

export function setSessionRefresher(refresher: (() => Promise<boolean>) | null): void {
  refreshSession = refresher;
}

export interface ApiOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Обязателен для финансовых операций: повтор с тем же ключом не создаст вторую запись. */
  idempotencyKey?: string;
}

async function send<T>(path: string, options: ApiOptions): Promise<T> {
  const headers: Record<string, string> = {};
  if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;

  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? null : JSON.stringify(options.body),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new ApiError(0, 'NETWORK');
  }

  if (response.ok) return (await response.json()) as T;

  const payload = (await response.json().catch(() => null)) as ApiErrorBody | null;
  const code = payload?.error?.code ?? (response.status >= 500 ? 'SERVER' : 'UNKNOWN');
  throw new ApiError(response.status, code);
}

export async function api<T>(path: string, options: ApiOptions = {}): Promise<T> {
  try {
    return await send<T>(path, options);
  } catch (error) {
    // Сессия истекла: один раз входим заново по initData. Ключ идемпотентности сохраняется.
    if (error instanceof ApiError && error.status === 401 && refreshSession && (await refreshSession())) {
      return send<T>(path, options);
    }
    throw error;
  }
}

export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}
