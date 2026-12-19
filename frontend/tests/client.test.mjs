import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApiClient } from '../src/api/client.ts';
import { ApiError } from '../src/api/errors.ts';
import { loadConfig, validateApiBaseUrl } from '../src/config/env.ts';

const config = loadConfig({ VITE_DATA_MODE: 'api', VITE_API_BASE_URL: 'http://127.0.0.1:5000/api/v1' });
const envelope = data => ({ success: true, message: 'OK', data });
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const client = fetch => createApiClient(config, { fetch });
const failure = (kind, status) => e => e instanceof ApiError && e.kind === kind && (status === undefined || e.status === status);

test('valid local and HTTPS API URLs are normalized', () => {
  assert.equal(validateApiBaseUrl(' http://127.0.0.1:5000/api/v1/ '), config.apiBaseUrl);
  assert.equal(validateApiBaseUrl('https://backend.example/api/v1'), 'https://backend.example/api/v1');
});
for (const value of ['', 'relative', '/api/v1', 'ftp://localhost/api/v1', 'http://remote.example/api/v1', 'https://user:pass@backend.example/api/v1', 'https://backend.example/api/v1?key=secret', 'https://backend.example/api/v1#key', 'http://localhost:5000', 'http://localhost:5000/api/v2']) test(`rejects invalid base URL ${value.replace('user:pass@', '')}`, () => assert.throws(() => validateApiBaseUrl(value), /VITE_API_BASE_URL/));
test('API mode requires environment configuration; mock default is explicit in UI', () => {
  assert.throws(() => loadConfig({ VITE_DATA_MODE: 'api' }), /VITE_API_BASE_URL/);
  assert.equal(loadConfig({}).mode, 'mock');
  assert.throws(() => loadConfig({ VITE_DATA_MODE: 'automatic' }), /VITE_DATA_MODE/);
});
test('timeouts are validated without printing environment values', () => {
  for (const value of ['0', '-1', 'Infinity', '1.5', 'secret', '120001', '']) assert.throws(() => loadConfig({ VITE_API_TIMEOUT_MS: value }), /VITE_API_TIMEOUT_MS/);
});
test('unwraps an envelope and retains metadata, nulls and warnings', async () => {
  const data = { items: [], nextCursor: 'next', score: null, warnings: ['PARTIAL'] };
  const result = await client(async () => json(envelope(data), 200, { 'X-Request-ID': 'health-1' })).get('/health');
  assert.deepEqual(result, { ...envelope(data), status: 200, requestId: 'health-1' });
});
for (const body of ['not json', '<html>gateway failure</html>', '']) test(`invalid JSON success is rejected: ${body || 'empty'}`, async () => {
  await assert.rejects(client(async () => new Response(body)).get('/health'), e => e instanceof ApiError && ['INVALID_JSON', 'INVALID_ENVELOPE'].includes(e.code));
});
for (const body of [null, [], {}, { success: false }, { success: true, message: 'OK' }, { success: true, data: {} }]) test(`invalid envelope ${JSON.stringify(body)}`, async () => assert.rejects(client(async () => json(body)).get('/health'), failure('invalid-response')));
test('normalizes network errors without leaking transport details', async () => {
  await assert.rejects(client(async () => { throw new Error('SECRET transport stack'); }).get('/health'), e => failure('network')(e) && !e.message.includes('SECRET'));
});
for (const status of [400, 401, 403, 404, 409, 422, 429, 500, 502, 503, 504]) test(`normalizes HTTP ${status} and backend errors`, async () => {
  let calls = 0;
  const api = client(async () => { calls++; return json({ success: false, message: 'SECRET', error: { code: 'EXPECTED_CODE', requestId: 'error-1' } }, status, { 'Retry-After': '30' }); });
  await assert.rejects(api.get('/shelters'), e => failure('http', status)(e) && e.code === 'EXPECTED_CODE' && e.requestId === 'error-1' && e.retryAfter === '30' && !e.message.includes('SECRET'));
  assert.equal(calls, 1);
});
test('gateway HTML errors retain HTTP status and safe message', async () => assert.rejects(client(async () => new Response('<html>private</html>', { status: 502 })).get('/health'), failure('http', 502)));
test('401 invokes the authentication lifecycle callback once', async () => {
  let count = 0;
  const api = createApiClient(config, { fetch: async () => json({}, 401), onUnauthorized: () => { count++; throw new Error('SECRET'); } });
  await assert.rejects(api.get('/auth/me'), failure('http', 401));
  assert.equal(count, 1);
});
test('query values are encoded, repeated and omitted correctly', async () => {
  let actual;
  await client(async url => { actual = url; return json(envelope({})); }).get('/shelters', { query: { search: 'Delhi & relief/हिंदी', limit: 25, active: false, missing: undefined, empty: null, resource: ['BLANKET', 'JACKET'] } });
  assert.equal(actual.searchParams.get('search'), 'Delhi & relief/हिंदी');
  assert.deepEqual(actual.searchParams.getAll('resource'), ['BLANKET', 'JACKET']);
  assert.equal(actual.searchParams.get('active'), 'false'); assert.ok(!actual.searchParams.has('missing')); assert.ok(!actual.searchParams.has('empty'));
});
test('auth, correlation and idempotency headers; no cookies or redirects', async () => {
  let actual;
  const api = createApiClient(config, { getAccessToken: async () => 'test-token', fetch: async (_, init) => { actual = init; return json(envelope({})); } });
  await api.post('/donations', { quantity: 1 }, { requestId: 'request-1', idempotencyKey: 'intent:1' });
  assert.equal(actual.headers.get('Authorization'), 'Bearer test-token');
  assert.equal(actual.headers.get('X-Request-ID'), 'request-1'); assert.equal(actual.headers.get('Idempotency-Key'), 'intent:1');
  assert.equal(actual.body, '{"quantity":1}'); assert.equal(actual.credentials, 'omit'); assert.equal(actual.redirect, 'error');
});
test('missing token omits Authorization and GET omits Content-Type', async () => {
  await client(async (_, init) => { assert.equal(init.headers.has('Authorization'), false); assert.equal(init.headers.has('Content-Type'), false); return json(envelope({})); }).get('/health');
});
for (const method of ['post', 'patch', 'put', 'delete']) test(`${method.toUpperCase()} sends exactly one request and never retries failure`, async () => {
  let count = 0;
  const api = client(async (_, init) => { count++; assert.equal(init.method, method.toUpperCase()); return json({}, 503); });
  await assert.rejects(method === 'delete' ? api.delete('/resource') : api[method]('/resource', {}), failure('http', 503));
  assert.equal(count, 1);
});
test('mock mode blocks transport even if a service is called', async () => {
  let calls = 0;
  const api = createApiClient({ ...config, mode: 'mock' }, { fetch: async () => { calls++; return json(envelope({})); } });
  await assert.rejects(api.get('/health'), failure('mode')); assert.equal(calls, 0);
});
test('API errors never return mock data', async () => {
  await assert.rejects(client(async () => json({}, 503)).get('/shelters'), failure('http', 503));
});
test('timeout bounds a stalled network request', async () => {
  await assert.rejects(client(() => new Promise(() => {})).get('/health', { timeoutMs: 10 }), failure('timeout'));
});
test('timeout also bounds a stalled token provider', async () => {
  let calls = 0;
  const api = createApiClient(config, { getAccessToken: () => new Promise(() => {}), fetch: async () => { calls++; return json(envelope({})); } });
  await assert.rejects(api.get('/health', { timeoutMs: 10 }), failure('timeout')); assert.equal(calls, 0);
});
test('cancellation before dispatch sends no request', async () => {
  const controller = new AbortController(); controller.abort(); let count = 0;
  await assert.rejects(client(async () => { count++; return json(envelope({})); }).get('/health', { signal: controller.signal }), failure('cancelled'));
  assert.equal(count, 0);
});
test('cancellation during a request aborts the transport', async () => {
  const controller = new AbortController(); let signal;
  const pending = client(async (_, init) => { signal = init.signal; return new Promise(() => {}); }).get('/health', { signal: controller.signal });
  await Promise.resolve(); controller.abort(); await assert.rejects(pending, failure('cancelled')); assert.ok(signal.aborted);
});
test('invalid paths and headers cannot escape the backend API', async () => {
  const api = client(async () => { throw new Error('should not dispatch'); });
  for (const path of ['https://example.com', '//example.com', '/../auth', '/shelters?token=private', '/ai/../health']) await assert.rejects(api.get(path), failure('configuration'));
  await assert.rejects(api.get('/health', { requestId: 'invalid\nvalue' }), failure('configuration'));
  await assert.rejects(api.post('/donations', {}, { idempotencyKey: '' }), failure('configuration'));
});
