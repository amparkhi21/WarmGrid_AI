import { setTimeout as delay } from 'node:timers/promises';
import type { Environment } from '../../config/env';
import { AppError } from '../../utils/app-error';
import { aiContracts, type AIInput, type AIOperation, type AIOutput } from './contracts';

export interface AIRequestContext { requestId: string; signal?: AbortSignal }
export interface AITransport {
  call<K extends AIOperation>(operation: K, input: AIInput<K>, context: AIRequestContext): Promise<AIOutput<K>>;
}
const error = (status: number, code: string) => new AppError(status, code, {
  AI_DISABLED: 'AI integration is disabled', AI_TIMEOUT: 'AI service timed out', AI_BUSY: 'AI service is busy',
  AI_RATE_LIMITED: 'AI service rate limit reached', AI_INVALID_RESPONSE: 'AI service returned an invalid response',
  AI_RESPONSE_TOO_LARGE: 'AI response exceeds the permitted size', AI_CANCELLED: 'AI request was cancelled',
  AI_INPUT_REJECTED: 'AI service cannot process the supplied data',
}[code] ?? 'AI service is unavailable');

export class AIEngineClient implements AITransport {
  private active = 0;
  constructor(private readonly config: Environment, private readonly http: typeof fetch = fetch) {}
  async call<K extends AIOperation>(operation: K, input: AIInput<K>, context: AIRequestContext): Promise<AIOutput<K>> {
    if (!this.config.AI_ENGINE_ENABLED) throw error(503, 'AI_DISABLED');
    if (context.signal?.aborted) throw error(499, 'AI_CANCELLED');
    // Reject overflow immediately; there is no unbounded in-memory request queue.
    if (this.active >= this.config.AI_ENGINE_MAX_CONCURRENCY) throw error(503, 'AI_BUSY');
    this.active++;
    const controller = new AbortController();
    const abort = () => controller.abort();
    context.signal?.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(abort, this.config.AI_ENGINE_TIMEOUT_MS);
    try {
      const contract = aiContracts[operation];
      const parsed = contract.request.safeParse(input);
      if (!parsed.success) throw new AppError(422, 'AI_INSUFFICIENT_DATA', 'Authoritative data is incompatible with AI service limits');
      const url = new URL(contract.path, this.config.AI_ENGINE_URL);
      if (contract.method === 'GET') for (const [key, value] of Object.entries(parsed.data)) url.searchParams.set(key, String(value));
      const body = contract.method === 'POST' ? JSON.stringify(parsed.data) : undefined;
      if (body && Buffer.byteLength(body) > 524288) throw new AppError(422, 'AI_SNAPSHOT_TOO_LARGE', 'AI snapshot exceeds the permitted size');
      const retries = operation.startsWith('explain') || operation === 'assistant' ? 0 : this.config.AI_ENGINE_MAX_RETRIES;
      for (let attempt = 0; ; attempt++) {
        try {
          const response = await this.http(url, { method: contract.method, redirect: 'error', signal: controller.signal,
            headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}),
              'X-Request-ID': /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(context.requestId) ? context.requestId : 'backend-ai',
              ...(this.config.AI_ENGINE_SERVICE_TOKEN ? { 'X-WarmGrid-Service-Token': this.config.AI_ENGINE_SERVICE_TOKEN } : {}) },
            ...(body ? { body } : {}) });
          if (!response.ok) {
            await response.body?.cancel();
            if ([502, 503, 504].includes(response.status)) throw error(503, 'AI_UNAVAILABLE');
            if (response.status === 429) throw error(429, 'AI_RATE_LIMITED');
            throw error(response.status === 422 || response.status === 400 ? 422 : 502, response.status === 422 || response.status === 400 ? 'AI_INPUT_REJECTED' : 'AI_INVALID_RESPONSE');
          }
          if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) { await response.body?.cancel(); throw error(502, 'AI_INVALID_RESPONSE'); }
          const length = response.headers.get('content-length');
          if (length && (!/^\d+$/.test(length) || Number(length) > this.config.AI_ENGINE_MAX_RESPONSE_BYTES)) { await response.body?.cancel(); throw error(502, 'AI_RESPONSE_TOO_LARGE'); }
          const chunks: Uint8Array[] = []; let total = 0;
          const reader = response.body?.getReader();
          if (!reader) throw error(502, 'AI_INVALID_RESPONSE');
          try {
            for (;;) { const { done, value } = await reader.read(); if (done) break;
              total += value.byteLength;
              if (total > this.config.AI_ENGINE_MAX_RESPONSE_BYTES) { await reader.cancel(); throw error(502, 'AI_RESPONSE_TOO_LARGE'); }
              chunks.push(value);
            }
          } finally { reader.releaseLock(); }
          let json: unknown;
          try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw error(502, 'AI_INVALID_RESPONSE'); }
          const result = contract.response.safeParse(json);
          if (!result.success) throw error(502, 'AI_INVALID_RESPONSE');
          return result.data.data as AIOutput<K>;
        } catch (cause) {
          if (controller.signal.aborted) throw error(context.signal?.aborted ? 499 : 504, context.signal?.aborted ? 'AI_CANCELLED' : 'AI_TIMEOUT');
          const failure = cause instanceof AppError ? cause : error(503, 'AI_UNAVAILABLE');
          if (attempt >= retries || !['AI_UNAVAILABLE'].includes(failure.code)) throw failure;
          try { await delay(Math.min(100 * 2 ** attempt, 1000) + Math.floor(Math.random() * 100), undefined, { signal: controller.signal }); }
          catch { throw error(context.signal?.aborted ? 499 : 504, context.signal?.aborted ? 'AI_CANCELLED' : 'AI_TIMEOUT'); }
        }
      }
    } finally { clearTimeout(timeout); context.signal?.removeEventListener('abort', abort); this.active--; }
  }
}
