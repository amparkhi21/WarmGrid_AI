import type { AppConfig } from '../config/env';
import { validateApiBaseUrl } from '../config/env';
import type { ApiResult } from '../types/api';
import { ApiError, httpMessage, isRecord, safeRequestId } from './errors';

export type QueryValue = string | number | boolean | null | undefined;
export type Query = Record<string, QueryValue | readonly QueryValue[]>;
export interface RequestOptions {
  query?: Query; signal?: AbortSignal; timeoutMs?: number; requestId?: string; idempotencyKey?: string;
}
export interface ClientDependencies {
  fetch?: typeof fetch; getAccessToken?: () => string | undefined | Promise<string | undefined>;
  onUnauthorized?: () => void;
}
export function createApiClient(config: AppConfig, dependencies: ClientDependencies = {}) {
  const base = validateApiBaseUrl(config.apiBaseUrl);
  const transport = dependencies.fetch ?? globalThis.fetch.bind(globalThis);
  async function request<T>(method: string, path: string, body: unknown, options: RequestOptions = {}): Promise<ApiResult<T>> {
    if (config.mode !== 'api') throw new ApiError('mode', 'MOCK_MODE', 'API requests are disabled in mock mode.');
    if (!/^\/[A-Za-z0-9/_-]*$/.test(path) || path.startsWith('//')) throw new ApiError('configuration', 'INVALID_PATH', 'Invalid backend API path.');
    const url = new URL(base + path);
    for (const [key, entry] of Object.entries(options.query ?? {})) {
      for (const value of Array.isArray(entry) ? entry : [entry]) if (value !== undefined && value !== null) url.searchParams.append(key, String(value));
    }
    const timeoutMs = options.timeoutMs ?? config.requestTimeoutMs;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw new ApiError('configuration', 'INVALID_TIMEOUT', 'Invalid request timeout.');
    const headers = new Headers({ Accept: 'application/json' });
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (options.requestId !== undefined) {
      const id = safeRequestId(options.requestId);
      if (!id) throw new ApiError('configuration', 'INVALID_REQUEST_ID', 'Invalid correlation ID.');
      headers.set('X-Request-ID', id);
    }
    if (options.idempotencyKey !== undefined) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(options.idempotencyKey)) throw new ApiError('configuration', 'INVALID_IDEMPOTENCY_KEY', 'Invalid operation key.');
      headers.set('Idempotency-Key', options.idempotencyKey);
    }
    const controller = new AbortController();
    let timedOut = false;
    const abort = () => controller.abort();
    if (options.signal?.aborted) controller.abort();
    else options.signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    let rejectAbort: (error: ApiError) => void = () => {};
    const abortError = () => new ApiError(timedOut ? 'timeout' : 'cancelled', timedOut ? 'TIMEOUT' : 'CANCELLED', timedOut ? 'The request timed out. Try again when the backend is available.' : 'The request was cancelled.');
    const onAbort = () => rejectAbort(abortError());
    const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
    controller.signal.addEventListener('abort', onAbort, { once: true });
    try {
      if (controller.signal.aborted) throw abortError();
      const execute = async (): Promise<ApiResult<T>> => {
        const token = await dependencies.getAccessToken?.();
        if (controller.signal.aborted) throw abortError();
        if (token) {
          if (/[\s\x00-\x1f\x7f]/.test(token)) throw new ApiError('configuration', 'INVALID_TOKEN', 'The authentication token is invalid.');
          headers.set('Authorization', `Bearer ${token}`);
        }
        const response = await transport(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal, credentials: 'omit', cache: 'no-store', redirect: 'error' });
        let parsed: unknown;
        try { const raw = await response.text(); parsed = raw ? JSON.parse(raw) as unknown : undefined; }
        catch { if (response.ok) throw new ApiError('invalid-response', 'INVALID_JSON', 'The backend returned an unreadable response.', response.status, safeRequestId(response.headers.get('X-Request-ID'))); }
        const error = isRecord(parsed) && isRecord(parsed.error) ? parsed.error : undefined;
        const requestId = safeRequestId(response.headers.get('X-Request-ID')) ?? safeRequestId(error?.requestId);
        if (!response.ok) {
          if (response.status === 401 && !controller.signal.aborted) { try { dependencies.onUnauthorized?.(); } catch { /* Preserve normalized errors. */ } }
          const code = typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code) ? error.code : `HTTP_${response.status}`;
          throw new ApiError('http', code, httpMessage(response.status), response.status, requestId, response.headers.get('Retry-After') ?? undefined);
        }
        if (!isRecord(parsed) || parsed.success !== true || typeof parsed.message !== 'string' || !('data' in parsed)) throw new ApiError('invalid-response', 'INVALID_ENVELOPE', 'The backend returned an unexpected response.', response.status, requestId);
        return { success: true, message: parsed.message, data: parsed.data as T, status: response.status, requestId };
      };
      return await Promise.race([execute(), aborted]);
    } catch (error) {
      if (controller.signal.aborted) throw abortError();
      if (error instanceof ApiError) throw error;
      throw new ApiError('network', 'NETWORK_ERROR', 'Cannot reach the backend. Check the connection and try again.');
    } finally {
      clearTimeout(timer); options.signal?.removeEventListener('abort', abort); controller.signal.removeEventListener('abort', onAbort);
    }
  }
  return {
    get: <T>(path: string, options?: RequestOptions) => request<T>('GET', path, undefined, options),
    post: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('POST', path, body, options),
    patch: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('PATCH', path, body, options),
    put: <T>(path: string, body?: unknown, options?: RequestOptions) => request<T>('PUT', path, body, options),
    delete: <T>(path: string, options?: RequestOptions) => request<T>('DELETE', path, undefined, options),
  };
}
export type ApiClient = ReturnType<typeof createApiClient>;
