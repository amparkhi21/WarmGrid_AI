import { generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { vi } from 'vitest';
import type { Jwks } from 'aws-jwt-verify/jwk';
import { createApp } from '../../src/app';
import { loadEnvironment } from '../../src/config/env';
import { buildDemoData, DEMO_ORGANIZATION_ID } from '../../src/database/demo-data';
import { authDemoUsers } from '../../src/database/auth-demo';
import { AuthService } from '../../src/auth/service';
import { cognitoIssuer, createCognitoTokenVerifier } from '../../src/auth/cognito';
import type { AuthStore, IdentityBinding } from '../../src/auth/types';
import { parseEntity, type User, type Organization } from '../../src/models/entities';

export const poolId = 'ap-south-1_OfflineTests';
export const clientId = 'warmgridofflinetestclient';
export const issuer = cognitoIssuer(poolId);
export const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicJwk = rsa.publicKey.export({ format: 'jwk' });
export const jwks: Jwks = { keys: [{ kty: 'RSA', n: publicJwk.n!, e: publicJwk.e!, kid: 'offline-key', alg: 'RS256', use: 'sig' }] };
export const signingKey = () => randomBytes(32).toString('base64');

export function cognitoConfig(overrides: NodeJS.ProcessEnv = {}) {
  return loadEnvironment({ NODE_ENV: 'test', LOG_LEVEL: 'silent', AUTH_MODE: 'cognito',
    COGNITO_USER_POOL_ID: poolId, COGNITO_CLIENT_ID: clientId,
    AUTH_REQUIRED_SCOPES: 'warmgrid-api/access', ...overrides });
}
export function demoConfig(overrides: NodeJS.ProcessEnv = {}) {
  return loadEnvironment({ NODE_ENV: 'development', LOG_LEVEL: 'silent', AUTH_MODE: 'demo',
    LOCAL_DEMO_AUTH_ENABLED: 'true', DEMO_TOKEN_SIGNING_KEY: signingKey(),
    DYNAMODB_ENDPOINT: 'http://127.0.0.1:8001', ...overrides });
}
export function jwt(claims: Record<string, unknown> = {}, header: Record<string, unknown> = {}, key: KeyObject = rsa.privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const encodedHeader = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'offline-key', typ: 'JWT', ...header })).toString('base64url');
  const encodedPayload = Buffer.from(JSON.stringify({ iss: issuer, sub: 'cognito-admin', iat: now - 1, exp: now + 600,
    client_id: clientId, token_use: 'access', scope: 'warmgrid-api/access', ...claims })).toString('base64url');
  const input = `${encodedHeader}.${encodedPayload}`;
  return `${input}.${sign('RSA-SHA256', Buffer.from(input), key).toString('base64url')}`;
}
export function memoryStore() {
  const users = new Map<string, User>();
  for (const record of buildDemoData()) if (record.type === 'User') users.set(record.entity.id, parseEntity('User', record.entity));
  for (const user of authDemoUsers()) users.set(user.id, user);
  const organization = parseEntity('Organization', buildDemoData().find((r) => r.type === 'Organization')!.entity);
  const organizations = new Map<string, Organization>([[organization.id, organization]]);
  const bindings = new Map<string, IdentityBinding>(Object.entries({
    'cognito-admin': 'USR-ADMIN', 'cognito-manager': 'USR-MANAGER', 'cognito-volunteer': 'USR-V1', 'cognito-donor': 'USR-DONOR',
  }).map(([subject, userId]) => [subject, { issuer, subject, organizationId: DEMO_ORGANIZATION_ID, userId }]));
  const store: AuthStore = {
    getBinding: vi.fn(async (requestedIssuer, subject) => requestedIssuer === issuer ? bindings.get(subject) : undefined),
    getUser: vi.fn(async (org, id) => { const user = users.get(id); return user?.organizationId === org ? user : undefined; }),
    getOrganization: vi.fn(async (org) => organizations.get(org)),
  };
  return { store, users, organizations, bindings };
}
export function cognitoApp(overrides: NodeJS.ProcessEnv = {}) {
  const config = cognitoConfig(overrides), data = memoryStore();
  const logger = { info: vi.fn(), error: vi.fn() };
  const service = new AuthService(config, { store: data.store, verifier: createCognitoTokenVerifier(config, jwks) });
  return { app: createApp(config, logger, service), service, logger, config, ...data };
}
export function demoApp(overrides: NodeJS.ProcessEnv = {}) {
  const config = demoConfig(overrides), data = memoryStore();
  const logger = { info: vi.fn(), error: vi.fn() };
  const service = new AuthService(config, { store: data.store });
  return { app: createApp(config, logger, service), service, config, logger, ...data };
}
