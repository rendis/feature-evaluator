import type { ApiError } from './types';

import { env } from '@/config/env';
import { getWorkspaceKey } from '@/stores/workspace-store';

export class ApiClientError extends Error {
  code: string;
  messageKey: string;
  details?: Record<string, unknown>;
  requestId: string;
  status: number;

  constructor(status: number, apiError: ApiError['error']) {
    super(apiError.message);
    this.name = 'ApiClientError';
    this.code = apiError.code;
    this.messageKey = apiError.messageKey;
    this.details = apiError.details;
    this.requestId = apiError.requestId;
    this.status = status;
  }
}

type TokenProvider = () => string | null;
let getAccessToken: TokenProvider | null = null;
let onTokenRejected: (() => void) | undefined;

export function setTokenProvider(provider: TokenProvider | null, onRejected?: () => void) {
  getAccessToken = provider;
  onTokenRejected = onRejected;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function responseError(response: Response) {
  const body: unknown = await response.json().catch(() => null);
  const error = isRecord(body) && isRecord(body.error) ? body.error : {};
  return new ApiClientError(response.status, {
    code: typeof error.code === 'string' ? error.code : 'UNKNOWN',
    message:
      typeof error.message === 'string' && error.message
        ? error.message
        : response.statusText || `HTTP ${response.status}`,
    messageKey:
      typeof error.messageKey === 'string'
        ? error.messageKey
        : response.status === 413
          ? 'error.bodyTooLarge'
          : 'error.unknown',
    requestId:
      typeof error.requestId === 'string'
        ? error.requestId
        : (response.headers.get('X-Request-ID') ?? ''),
    details: isRecord(error.details) ? error.details : undefined,
  });
}

function requestHeaders(options: RequestInit, token?: string | null) {
  const headers = new Headers(options.headers);

  if (!headers.has('Content-Type') && options.body && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  headers.set('X-Workspace', getWorkspaceKey());

  return headers;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const url = `${env.apiUrl}${path}`;
  const token = getAccessToken?.();
  const headers = requestHeaders(options, token);
  // Let query observers that unsubscribe in the same turn cancel before starting I/O.
  // Capture workspace and credentials first so the request cannot change identities.
  if (options.signal && !options.method) {
    await Promise.resolve();
    options.signal.throwIfAborted();
  }
  const response = await fetch(url, { ...options, headers });

  if (!response.ok) {
    const error = await responseError(response);
    // A delayed 401 must never discard an already renewed session.
    if (
      response.status === 401 &&
      error.messageKey === 'error.invalidToken' &&
      path.startsWith('/admin/') &&
      token &&
      token === getAccessToken?.()
    ) {
      onTokenRejected?.();
    }
    throw error;
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return response.json() as Promise<T>;
}

export const api = {
  get: <T>(path: string, signal?: AbortSignal) => request<T>(path, { signal }),
  post: <T>(path: string, body?: unknown, signal?: AbortSignal) =>
    request<T>(path, { method: 'POST', body: JSON.stringify(body), signal }),
  postForm: <T>(path: string, formData: FormData) =>
    request<T>(path, { method: 'POST', body: formData }),
  put: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PUT', body: JSON.stringify(body) }),
  patch: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PATCH', body: JSON.stringify(body) }),
  delete: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'DELETE', body: JSON.stringify(body) }),
};
