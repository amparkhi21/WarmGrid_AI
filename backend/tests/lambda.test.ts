import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2, Context } from 'aws-lambda';
import { describe, expect, it, vi } from 'vitest';
import { handler } from '../src/lambda';

function event(path: string, overrides: Partial<APIGatewayProxyEventV2> = {}): APIGatewayProxyEventV2 {
  return {
    version: '2.0', routeKey: 'ANY /{proxy+}', rawPath: path, rawQueryString: '',
    headers: { host: 'localhost' }, isBase64Encoded: false,
    requestContext: {
      accountId: 'local', apiId: 'local', domainName: 'localhost', domainPrefix: 'localhost',
      http: { method: 'GET', path, protocol: 'HTTP/1.1', sourceIp: '127.0.0.1', userAgent: 'vitest' },
      requestId: 'gateway-local', routeKey: 'ANY /{proxy+}', stage: '$default', time: '', timeEpoch: 0,
    },
    ...overrides,
  };
}

async function invoke(input: APIGatewayProxyEventV2) {
  const context = { awsRequestId: 'lambda-local', getRemainingTimeInMillis: () => 10000 } as Context;
  return await handler(input, context, vi.fn()) as APIGatewayProxyStructuredResultV2;
}

describe('Lambda HTTP API v2 adapter', () => {
  it('serves health without opening a port or calling AWS', async () => {
    const response = await invoke(event('/api/v1/health'));
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body ?? '')).toEqual({
      success: true, message: 'WarmGrid AI backend is running',
      data: { status: 'healthy', service: 'warmgrid-backend', version: '1.0.0' },
    });
    expect(response.headers?.['x-request-id']).toBeTruthy();
  });

  it('preserves the error envelope for unknown routes', async () => {
    const response = await invoke(event('/unknown'));
    expect(response.statusCode).toBe(404);
    expect(JSON.parse(response.body ?? '')).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
  });

  it('handles allowed origins and caller request IDs through API Gateway', async () => {
    const response = await invoke(event('/api/v1/health', {
      headers: { host: 'localhost', origin: 'http://localhost:5174', 'x-request-id': 'caller-123' },
    }));
    expect(response.statusCode).toBe(200);
    expect(response.headers?.['access-control-allow-origin']).toBe('http://localhost:5174');
    expect(response.headers?.['x-request-id']).toBe('caller-123');
  });
});
