import { describe, expect, it, vi } from 'vitest';
import { loadEnvironment } from '../src/config/env';
import { AIEngineClient } from '../src/integrations/ai/client';
import { aiContracts } from '../src/integrations/ai/contracts';
const context = { requestId: 'unit-correlation' };
const config = (env: NodeJS.ProcessEnv = {}) => loadEnvironment({ AI_ENGINE_ENABLED: 'true', AI_ENGINE_MAX_RETRIES: '0', ...env });
const healthy = () => Response.json({ success: true, message: 'ok', data: { service: 'warmgrid-ai-engine', status: 'healthy', version: '1.0.0' } });
describe('typed AI HTTP boundary', () => {
  it('validates healthy responses and forwards only service headers and a correlation ID', async () => {
    const http = vi.fn<typeof fetch>(async () => healthy());
    expect(await new AIEngineClient(config(), http).call('health', {}, context)).toMatchObject({ status: 'healthy' });
    const [url, init] = http.mock.calls[0]!;
    expect(String(url)).toBe('http://127.0.0.1:8002/api/v1/health');
    expect(init?.headers).toEqual({ Accept: 'application/json', 'X-Request-ID': context.requestId });
    expect(init?.redirect).toBe('error');
  });
  it('does not contact a disabled engine', async () => {
    const http = vi.fn<typeof fetch>();
    await expect(new AIEngineClient(config({ AI_ENGINE_ENABLED: 'false' }), http).call('health', {}, context)).rejects.toMatchObject({ statusCode: 503, code: 'AI_DISABLED' });
    expect(http).not.toHaveBeenCalled();
  });
  it.each([
    ['invalid JSON', () => new Response('{', { headers: { 'Content-Type': 'application/json' } }), 'AI_INVALID_RESPONSE'],
    ['wrong schema', () => Response.json({ success: true, message: 'ok', data: { status: 'pretend' } }), 'AI_INVALID_RESPONSE'],
    ['wrong content type', () => new Response('<html>internal</html>'), 'AI_INVALID_RESPONSE'],
    ['too large declared response', () => new Response('{}', { headers: { 'Content-Type': 'application/json', 'Content-Length': '99999999' } }), 'AI_RESPONSE_TOO_LARGE'],
    ['too large streamed response', () => new Response(' '.repeat(2048), { headers: { 'Content-Type': 'application/json' } }), 'AI_RESPONSE_TOO_LARGE'],
    ['rate limit', () => new Response('', { status: 429 }), 'AI_RATE_LIMITED'],
    ['upstream validation', () => new Response('secret details', { status: 422 }), 'AI_INPUT_REJECTED'],
    ['upstream unavailable', () => new Response('private host', { status: 503 }), 'AI_UNAVAILABLE'],
  ])('rejects %s without exposing upstream details', async (_name, response, code) => {
    const client = new AIEngineClient(config({ AI_ENGINE_MAX_RESPONSE_BYTES: '1024' }), vi.fn(async () => response()));
    await expect(client.call('health', {}, context)).rejects.toMatchObject({ code });
    await expect(client.call('health', {}, context)).rejects.not.toThrow(/private host|secret details/);
  });
  it('maps connection failure without leaking addresses or credentials', async () => {
    const client = new AIEngineClient(config(), vi.fn(async () => { throw new TypeError('http://private-service secret'); }));
    await expect(client.call('health', {}, context)).rejects.toMatchObject({ code: 'AI_UNAVAILABLE', message: 'AI service is unavailable' });
  });
  it('retries a safe transient read with a bounded retry count', async () => {
    const http = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('connection refused')).mockResolvedValueOnce(healthy());
    await expect(new AIEngineClient(config({ AI_ENGINE_MAX_RETRIES: '1' }), http).call('health', {}, context)).resolves.toHaveProperty('status', 'healthy');
    expect(http).toHaveBeenCalledTimes(2);
  });
  it('does not retry rate limits or paid-capable generation', async () => {
    const limited = vi.fn<typeof fetch>(async () => new Response('', { status: 429 }));
    await expect(new AIEngineClient(config({ AI_ENGINE_MAX_RETRIES: '3' }), limited).call('health', {}, context)).rejects.toMatchObject({ code: 'AI_RATE_LIMITED' });
    expect(limited).toHaveBeenCalledTimes(1);
    const failed = vi.fn<typeof fetch>(async () => { throw new TypeError('connection refused'); });
    await expect(new AIEngineClient(config({ AI_ENGINE_MAX_RETRIES: '3' }), failed).call('explainRisk', { context: { organizationId: 'ORG-1' } }, context)).rejects.toMatchObject({ code: 'AI_UNAVAILABLE' });
    expect(failed).toHaveBeenCalledTimes(1);
  });
  const blockedFetch: typeof fetch = async (_url, options) => new Promise((_resolve, reject) => options?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }));
  it('aborts on deadline and releases concurrency permits', async () => {
    const http = vi.fn(blockedFetch), client = new AIEngineClient(config({ AI_ENGINE_TIMEOUT_MS: '100', AI_ENGINE_MAX_CONCURRENCY: '1' }), http);
    await expect(client.call('health', {}, context)).rejects.toMatchObject({ statusCode: 504, code: 'AI_TIMEOUT' });
    http.mockImplementation(async () => healthy());
    await expect(client.call('health', {}, context)).resolves.toHaveProperty('status', 'healthy');
  });
  it('supports caller cancellation and rejects overflow without queue growth', async () => {
    const client = new AIEngineClient(config({ AI_ENGINE_MAX_CONCURRENCY: '1' }), blockedFetch), controller = new AbortController();
    const pending = client.call('health', {}, { ...context, signal: controller.signal });
    const rejection = expect(pending).rejects.toMatchObject({ code: 'AI_CANCELLED' });
    await expect(client.call('health', {}, context)).rejects.toMatchObject({ code: 'AI_BUSY' });
    controller.abort(); await rejection;
  });
  it('rejects an already cancelled request before opening a connection', async () => {
    const http = vi.fn<typeof fetch>();
    await expect(new AIEngineClient(config(), http).call('health', {}, { ...context, signal: AbortSignal.abort() })).rejects.toHaveProperty('code', 'AI_CANCELLED');
    expect(http).not.toHaveBeenCalled();
  });
  it('all paths are fixed and calculation results contain no mutation capability', () => {
    for (const op of Object.values(aiContracts)) expect(op.path).toMatch(/^\/api\/v1\/[a-z/-]+$/);
    expect(Object.keys(aiContracts)).not.toContain('approve');
  });
});
describe('AI service configuration', () => {
  it.each([
    ['AI_ENGINE_TIMEOUT_MS', '99'], ['AI_ENGINE_TIMEOUT_MS', '60001'], ['AI_ENGINE_MAX_RETRIES', '4'],
    ['AI_ENGINE_MAX_CONCURRENCY', '0'], ['AI_ENGINE_CACHE_TTL_SECONDS', '301'], ['AI_ENGINE_MAX_RESPONSE_BYTES', '1'],
    ['AI_ENGINE_URL', 'http://169.254.169.254'], ['AI_ENGINE_URL', 'https://user:password@example.com'],
    ['AI_ENGINE_URL', 'http://127.0.0.1:8002/path'], ['AI_ENGINE_URL', 'http://127.0.0.1:8002?url=example.com'],
    ['AI_ENGINE_ENABLED', 'yes'], ['AI_RECOMMENDATION_SIGNING_KEY', 'password'],
  ])('rejects unsafe %s', (key, value) => expect(() => config({ [key]: value })).toThrow('Invalid environment configuration'));
  it('rejects local service origins in Lambda even in development', () => {
    expect(() => config({ AWS_LAMBDA_FUNCTION_NAME: 'test-function' })).toThrow('AI_ENGINE_URL');
  });
  it('can disable a remote integration without retaining unused service credentials', () => {
    expect(config({ AI_ENGINE_ENABLED: 'false', AI_ENGINE_URL: 'https://ai.example.com' }).AI_ENGINE_ENABLED).toBe(false);
  });
  it('requires an approved HTTPS origin and separate service authentication', () => {
    expect(() => config({ AI_ENGINE_URL: 'https://ai.example.com', AI_ENGINE_APPROVED_ORIGIN: 'https://ai.example.com' })).toThrow('AI_ENGINE_SERVICE_TOKEN');
    expect(config({ AI_ENGINE_URL: 'https://ai.example.com', AI_ENGINE_APPROVED_ORIGIN: 'https://ai.example.com', AI_ENGINE_SERVICE_TOKEN: 'x'.repeat(32), AI_RECOMMENDATION_SIGNING_KEY: Buffer.alloc(32, 9).toString('base64') }).AI_ENGINE_URL).toBe('https://ai.example.com');
  });
});
