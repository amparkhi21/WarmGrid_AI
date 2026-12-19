import { describe, expect, it } from 'vitest';
import { loadEnvironment } from '../src/config/env';
import { createDynamoDBDocumentClient } from '../src/config/dynamodb';

describe('environment configuration', () => {
  it('has local defaults without credentials or a database', () => {
    expect(loadEnvironment({})).toEqual({
      NODE_ENV: 'development', PORT: 5000,
      CORS_ORIGINS: ['http://localhost:5173', 'http://localhost:5174'],
      JSON_BODY_LIMIT_BYTES: 102400, LOG_LEVEL: 'info', AWS_REGION: 'ap-south-1',
      DYNAMODB_TABLE_NAME: 'warmgrid-local',
      WARMALERT_ENABLED: false, WARMALERT_TRACKING_SECRET: '', WARMALERT_RETENTION_DAYS: 30,
      WARMALERT_DUPLICATE_WINDOW_MINUTES: 30, WARMALERT_SUBMIT_RATE_PER_HOUR: 8, WARMALERT_TRACK_RATE_PER_MINUTE: 20,
      EMERGENCY_NOTIFICATIONS_ENABLED: false, EMERGENCY_SNS_TOPIC_ARN: '',
      EMERGENCY_RATE_LIMIT_PER_MINUTE: 12, EMERGENCY_READ_RATE_LIMIT_PER_MINUTE: 240,
      AUTH_MODE: 'disabled', LOCAL_DEMO_AUTH_ENABLED: false, DEMO_TOKEN_TTL_SECONDS: 300,
      AUTH_REQUIRED_SCOPES: [], AUTH_RATE_LIMIT_PER_MINUTE: 60, DEMO_LOGIN_RATE_LIMIT_PER_MINUTE: 10,
      AI_ENGINE_ENABLED: false, AI_ENGINE_URL: 'http://127.0.0.1:8002', AI_ENGINE_TIMEOUT_MS: 15000,
      AI_ENGINE_MAX_RETRIES: 1, AI_ENGINE_MAX_CONCURRENCY: 4, AI_ENGINE_CACHE_TTL_SECONDS: 30, AI_ENGINE_MAX_RESPONSE_BYTES: 4194304,
      AI_RATE_LIMIT_PER_MINUTE: 30,
      DASHBOARD_MAX_RECORDS: 10000, DASHBOARD_TIMEOUT_MS: 8000, DASHBOARD_AI_TIMEOUT_MS: 5000,
      DASHBOARD_MAX_CONCURRENCY: 8, DASHBOARD_RATE_LIMIT_PER_MINUTE: 60,
      DASHBOARD_COLD_WARNING_C: 5,
    });
  });

  it('parses explicit configuration and trims origins', () => {
    expect(loadEnvironment({
      NODE_ENV: 'development', PORT: '9000', JSON_BODY_LIMIT_BYTES: '2048', LOG_LEVEL: 'error',
      CORS_ORIGINS: 'https://app.example, http://localhost:5174 ',
      AWS_REGION: 'us-east-1', DYNAMODB_ENDPOINT: 'http://localhost:8000',
    })).toMatchObject({
      PORT: 9000, JSON_BODY_LIMIT_BYTES: 2048,
      CORS_ORIGINS: ['https://app.example', 'http://localhost:5174'],
      DYNAMODB_ENDPOINT: 'http://localhost:8000',
    });
  });

  it.each([
    ['PORT', '0'], ['PORT', '65536'], ['PORT', ''], ['PORT', 'abc'], ['PORT', '5.5'],
    ['NODE_ENV', 'staging'], ['LOG_LEVEL', 'debug'], ['AWS_REGION', ''],
    ['JSON_BODY_LIMIT_BYTES', '0'], ['JSON_BODY_LIMIT_BYTES', '1048577'],
    ['CORS_ORIGINS', '*'], ['CORS_ORIGINS', ''], ['CORS_ORIGINS', 'null'],
    ['CORS_ORIGINS', 'https://app.example/path'], ['CORS_ORIGINS', 'https://app.example/'],
    ['CORS_ORIGINS', 'https://user:password@app.example'],
    ['DYNAMODB_ENDPOINT', 'not-a-url'], ['DYNAMODB_ENDPOINT', 'ftp://localhost:8000'],
    ['DYNAMODB_ENDPOINT', 'http://user:password@localhost:8000'],
    ['DYNAMODB_ENDPOINT', 'http://localhost:8000?secret=value'],
  ])('rejects invalid %s configuration (%s)', (field, value) => {
    expect(() => loadEnvironment({ [field]: value })).toThrow(`Invalid environment configuration: ${field}`);
  });

  it('reports invalid field names without exposing their values', () => {
    expect(() => loadEnvironment({ PORT: 'private-secret' }))
      .toThrow('Invalid environment configuration: PORT');
  });

  it('treats a blank optional DynamoDB endpoint as unset', () => {
    expect(loadEnvironment({ DYNAMODB_ENDPOINT: '' }).DYNAMODB_ENDPOINT).toBeUndefined();
  });
});

describe('DynamoDB client foundation', () => {
  it('constructs a client with lazy standard-chain credentials and no network requests', async () => {
    const client = createDynamoDBDocumentClient(loadEnvironment({}));
    try {
      expect(await client.config.region()).toBe('ap-south-1');
      expect(typeof client.config.credentials).toBe('function');
    } finally {
      client.destroy();
    }
  });

  it('supports a local endpoint with local-only dummy signing credentials', async () => {
    const client = createDynamoDBDocumentClient(loadEnvironment({ DYNAMODB_ENDPOINT: 'http://localhost:8000' }));
    try {
      const endpoint = await client.config.endpoint?.();
      expect(endpoint).toMatchObject({ protocol: 'http:', hostname: 'localhost', port: 8000 });
      expect(typeof client.config.credentials).toBe('function');
    } finally {
      client.destroy();
    }
  });
});
