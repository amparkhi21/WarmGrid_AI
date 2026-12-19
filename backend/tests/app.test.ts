import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { loadEnvironment } from '../src/config/env';
import { errorHandler } from '../src/middleware/error-handler';
import { requestId } from '../src/middleware/request-id';
import { createLogger } from '../src/utils/logger';

const config = loadEnvironment({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
const app = createApp(config);
const healthPath = '/api/v1/health';

function expectFailure(response: request.Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers['content-type']).toMatch(/application\/json/);
  expect(response.body).toEqual({
    success: false,
    message: expect.any(String),
    error: { code, requestId: response.headers['x-request-id'] },
  });
  expect(response.body.error.requestId).toBeTruthy();
}

describe('health and routing', () => {
  it('returns the exact health contract without cloud services', async () => {
    const response = await request(app).get(healthPath);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      success: true,
      message: 'WarmGrid AI backend is running',
      data: { status: 'healthy', service: 'warmgrid-backend', version: '1.0.0' },
    });
    expect(response.headers['x-powered-by']).toBeUndefined();
    expect(response.headers['x-content-type-options']).toBe('nosniff');
  });

  it.each(['/missing', '/api/v1/shelters', '/'])('returns a JSON 404 for %s', async (path) => {
    expectFailure(await request(app).get(path), 404, 'NOT_FOUND');
  });

  it('does not implement business operations', async () => {
    expectFailure(await request(app).post('/api/v1/donations').send({ quantity: 10 }), 404, 'NOT_FOUND');
  });
});

describe('body parsing and consistent errors', () => {
  it('rejects malformed JSON without reflecting the body', async () => {
    const response = await request(app).post(healthPath)
      .set('Content-Type', 'application/json').send('{"secret":"private-token",');
    expectFailure(response, 400, 'INVALID_JSON');
    expect(JSON.stringify(response.body)).not.toContain('private-token');
  });

  it('rejects primitive JSON under strict parsing', async () => {
    expectFailure(await request(app).post(healthPath)
      .set('Content-Type', 'application/json').send('42'), 400, 'INVALID_JSON');
  });

  it('enforces the configured JSON body size', async () => {
    const smallApp = createApp({ ...config, JSON_BODY_LIMIT_BYTES: 32 });
    expectFailure(await request(smallApp).post(healthPath)
      .send({ value: 'x'.repeat(128) }), 413, 'PAYLOAD_TOO_LARGE');
  });

  it('normalizes unsupported charsets', async () => {
    expectFailure(await request(app).post(healthPath)
      .set('Content-Type', 'application/json; charset=iso-8859-1')
      .send('{}'), 415, 'UNSUPPORTED_MEDIA_TYPE');
  });

  it('sanitizes unexpected async errors and their logs', async () => {
    const logger = { info: vi.fn(), error: vi.fn() };
    const failingApp = express();
    failingApp.use(requestId);
    failingApp.get('/failure', async () => { throw new Error('private-password'); });
    failingApp.use(errorHandler(logger));
    const response = await request(failingApp).get('/failure');
    expectFailure(response, 500, 'INTERNAL_SERVER_ERROR');
    expect(response.body.message).toBe('An unexpected error occurred');
    expect(logger.error).toHaveBeenCalledWith('request_failed', {
      requestId: response.headers['x-request-id'], code: 'INTERNAL_SERVER_ERROR', statusCode: 500,
    });
    expect(JSON.stringify([response.body, logger.error.mock.calls])).not.toContain('private-password');
  });
});

describe('CORS', () => {
  it.each(['http://localhost:5173', 'http://localhost:5174'])('allows %s', async (origin) => {
    const response = await request(app).get(healthPath).set('Origin', origin);
    expect(response.status).toBe(200);
    expect(response.headers['access-control-allow-origin']).toBe(origin);
    expect(response.headers.vary).toContain('Origin');
    expect(response.headers['access-control-expose-headers']).toBe('X-Request-ID');
    expect(response.headers['access-control-allow-credentials']).toBeUndefined();
  });

  it('accepts requests without an Origin header', async () => {
    const response = await request(app).get(healthPath);
    expect(response.status).toBe(200);
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it.each(['https://untrusted.example', 'http://localhost:5173.evil.example', 'null'])('denies %s', async (origin) => {
    const response = await request(app).get(healthPath).set('Origin', origin);
    expectFailure(response, 403, 'CORS_ORIGIN_DENIED');
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('honors a custom allowlist', async () => {
    const custom = createApp({ ...config, CORS_ORIGINS: ['https://warmgrid.example'] });
    expect((await request(custom).get(healthPath).set('Origin', 'https://warmgrid.example')).status).toBe(200);
    expectFailure(await request(custom).get(healthPath).set('Origin', 'http://localhost:5173'), 403, 'CORS_ORIGIN_DENIED');
  });

  it('responds to preflight requests with request ID support', async () => {
    const response = await request(app).options(healthPath)
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'Content-Type,X-Request-ID');
    expect(response.status).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(response.headers['access-control-allow-headers']).toContain('X-Request-ID');
    expect(response.headers['x-request-id']).toBeTruthy();
  });

  it('rejects disallowed preflight requests', async () => {
    expectFailure(await request(app).options(healthPath)
      .set('Origin', 'https://untrusted.example')
      .set('Access-Control-Request-Method', 'GET'), 403, 'CORS_ORIGIN_DENIED');
  });
});

describe('request IDs and safe logs', () => {
  it('generates a unique UUID per request', async () => {
    const first = await request(app).get(healthPath);
    const second = await request(app).get(healthPath);
    expect(first.headers['x-request-id']).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    expect(second.headers['x-request-id']).not.toBe(first.headers['x-request-id']);
  });

  it('preserves a safe incoming ID and uses it in errors', async () => {
    const response = await request(app).get('/missing').set('X-Request-ID', 'frontend-request_123');
    expect(response.headers['x-request-id']).toBe('frontend-request_123');
    expectFailure(response, 404, 'NOT_FOUND');
  });

  it.each(['unsafe id with spaces', 'x'.repeat(129)])('replaces unsafe or oversized IDs', async (incoming) => {
    const response = await request(app).get(healthPath).set('X-Request-ID', incoming);
    expect(response.headers['x-request-id']).not.toBe(incoming);
    expect(response.headers['x-request-id']).toHaveLength(36);
  });

  it('logs only approved metadata without request content', async () => {
    const output = vi.spyOn(console, 'info').mockImplementation(() => {});
    const loggedApp = createApp({ ...config, LOG_LEVEL: 'info' });
    const response = await request(loggedApp).post('/private-path?token=query-secret')
      .set('Authorization', 'Bearer header-secret')
      .set('Cookie', 'session=cookie-secret')
      .send({ password: 'body-secret' });
    expect(output).toHaveBeenCalledTimes(1);
    const record = JSON.parse(output.mock.calls[0]?.[0] as string);
    expect(record).toEqual({
      event: 'request_completed', requestId: response.headers['x-request-id'],
      method: 'POST', statusCode: 404, durationMs: expect.any(Number),
    });
  });

  it('can silence logs or restrict them to errors', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    createLogger('silent').info('event', {});
    createLogger('silent').error('event', {});
    createLogger('error').info('event', {});
    expect(info).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    createLogger('error').error('failure', { statusCode: 500 });
    expect(error).toHaveBeenCalledOnce();
  });
});
