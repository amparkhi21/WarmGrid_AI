import { createHmac, generateKeyPairSync } from 'node:crypto';
import express, { type RequestHandler } from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { loadEnvironment } from '../src/config/env';
import { createDemoToken } from '../src/auth/demo-token';
import { normalizeRole, rolePermissions } from '../src/auth/roles';
import { requireAuth, requireOrganizationAccess, requireResourceOwnership, requireRoles } from '../src/middleware/auth';
import { requestId } from '../src/middleware/request-id';
import { errorHandler } from '../src/middleware/error-handler';
import { DEMO_ORGANIZATION_ID } from '../src/database/demo-data';
import { cognitoApp, cognitoConfig, demoApp, demoConfig, jwt, signingKey } from './helpers/auth';

const me = '/api/v1/auth/me', permissions = '/api/v1/auth/permissions', login = '/api/v1/auth/demo-login';
function failure(response: request.Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.body).toEqual({ success: false, message: expect.any(String),
    error: { code, requestId: response.headers['x-request-id'] } });
}

describe('verified Cognito access tokens and authentication endpoints (offline keys)', () => {
  it('returns a safe profile using the real verifier and locally generated JWKS', async () => {
    const { app } = cognitoApp();
    const response = await request(app).get(me).set('Authorization', `Bearer ${jwt()}`);
    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({ id: 'USR-ADMIN', name: 'Demo Administrator', email: 'admin@warmgrid.example',
      role: 'NGO_ADMIN', isDemo: true, organization: { id: DEMO_ORGANIZATION_ID, name: 'Fictional Aurora Winter Relief NGO' } });
    expect(response.headers['cache-control']).toBe('no-store');
  });
  it.each(['', 'Basic abc', 'Bearer invalid', 'Bearer a.b.', 'Bearer a.b.c, Bearer a.b.c'])('rejects missing or malformed authorization %s', async (authorization) => {
    const { app, store } = cognitoApp();
    const response = await request(app).get(me).set('Authorization', authorization);
    failure(response, 401, 'UNAUTHORIZED');
    expect(response.headers['www-authenticate']).toBe('Bearer');
    expect(store.getBinding).not.toHaveBeenCalled();
  });
  it.each([
    ['expired', { exp: 1 }], ['wrong issuer', { iss: 'https://untrusted.example/pool' }],
    ['wrong client', { client_id: 'wrongclient' }], ['ID token', { token_use: 'id', aud: 'warmgridofflinetestclient' }],
    ['missing expiry', { exp: undefined }], ['future issued-at', { iat: 4102444800, exp: 4102444900 }],
    ['missing subject', { sub: undefined }], ['future not-before', { nbf: 4102444800 }],
  ])('rejects %s before database access', async (_name, claims) => {
    const { app, store } = cognitoApp();
    const response = await request(app).get(me).set('Authorization', `Bearer ${jwt(claims)}`);
    failure(response, 401, 'UNAUTHORIZED');
    expect(store.getBinding).not.toHaveBeenCalled();
  });
  it('rejects an invalid signature signed by a different RSA key', async () => {
    const { app } = cognitoApp();
    const alternate = generateKeyPairSync('rsa', { modulusLength: 2048 });
    failure(await request(app).get(me).set('Authorization', `Bearer ${jwt({}, {}, alternate.privateKey)}`), 401, 'UNAUTHORIZED');
  });
  it('rejects unsigned tokens and algorithm substitution', async () => {
    const { app } = cognitoApp();
    failure(await request(app).get(me).set('Authorization', `Bearer ${jwt({}, { alg: 'none' })}`), 401, 'UNAUTHORIZED');
    failure(await request(app).get(me).set('Authorization', `Bearer ${jwt({}, { alg: 'HS256' })}`), 401, 'UNAUTHORIZED');
  });
  it('requires every configured scope, rather than any one scope', async () => {
    const { app } = cognitoApp({ AUTH_REQUIRED_SCOPES: 'warmgrid-api/access profile:read' });
    failure(await request(app).get(me).set('Authorization', `Bearer ${jwt()}`), 403, 'FORBIDDEN');
    expect((await request(app).get(me).set('Authorization', `Bearer ${jwt({ scope: 'warmgrid-api/access profile:read' })}`)).status).toBe(200);
  });
  it('rejects an unmapped subject without automatically creating users', async () => {
    const { app, users } = cognitoApp();
    failure(await request(app).get(me).set('Authorization', `Bearer ${jwt({ sub: 'not-provisioned', email: 'admin@warmgrid.example' })}`), 403, 'FORBIDDEN');
    expect(users.size).toBe(11);
  });
  it.each(['inactive', 'archived', 'missing'])('rejects an %s application user', async (state) => {
    const { app, users } = cognitoApp();
    const user = users.get('USR-ADMIN')!;
    if (state === 'missing') users.delete(user.id);
    else users.set(user.id, { ...user, ...(state === 'inactive' ? { status: 'INACTIVE' as const } : { deletedAt: new Date().toISOString() }) });
    failure(await request(app).get(me).set('Authorization', `Bearer ${jwt()}`), 403, 'FORBIDDEN');
  });
  it.each(['INACTIVE', 'MISSING'])('rejects %s organization membership', async (state) => {
    const { app, organizations } = cognitoApp();
    if (state === 'MISSING') organizations.delete(DEMO_ORGANIZATION_ID);
    else organizations.set(DEMO_ORGANIZATION_ID, { ...organizations.get(DEMO_ORGANIZATION_ID)!, status: 'INACTIVE' });
    failure(await request(app).get(me).set('Authorization', `Bearer ${jwt()}`), 403, 'FORBIDDEN');
  });
  it('ignores client claims, query parameters and headers that attempt privilege escalation', async () => {
    const { app } = cognitoApp();
    const token = jwt({ sub: 'cognito-donor', role: 'NGO_ADMIN', organizationId: 'OTHER', 'cognito:groups': ['NGO_ADMIN'] });
    const response = await request(app).get(`${permissions}?role=NGO_ADMIN&organizationId=OTHER`)
      .set('Authorization', `Bearer ${token}`).set('X-Role', 'NGO_ADMIN').set('X-Organization-ID', 'OTHER');
    expect(response.status).toBe(200);
    expect(response.body.data).toEqual({ role: 'DONOR', permissions: rolePermissions.DONOR });
    expect(response.body.data.permissions).not.toContain('users:manage');
  });
  it('uses current database roles on every request', async () => {
    const { app, users } = cognitoApp();
    const token = jwt();
    expect((await request(app).get(permissions).set('Authorization', `Bearer ${token}`)).body.data.role).toBe('NGO_ADMIN');
    users.set('USR-ADMIN', { ...users.get('USR-ADMIN')!, role: 'DONOR' });
    expect((await request(app).get(permissions).set('Authorization', `Bearer ${token}`)).body.data.role).toBe('DONOR');
  });
  it('keeps health public even when authentication is enabled', async () => {
    const { app, store } = cognitoApp();
    expect((await request(app).get('/api/v1/health')).status).toBe(200);
    expect(store.getBinding).not.toHaveBeenCalled();
  });
  it('sanitizes database failures without leaking headers, tokens or private fields to responses or logs', async () => {
    const { app, store, logger } = cognitoApp();
    const token = jwt();
    vi.mocked(store.getBinding).mockRejectedValue(new Error('private database password'));
    const response = await request(app).get(me).set('Authorization', `Bearer ${token}`);
    failure(response, 500, 'INTERNAL_SERVER_ERROR');
    const output = JSON.stringify([response.body, logger.info.mock.calls, logger.error.mock.calls]);
    expect(output).not.toContain(token); expect(output).not.toContain('private database password');
    expect(output).not.toContain('Authorization'); expect(output).not.toContain('cognito-admin');
  });
  it('fails closed by default without attempting authentication or database initialization', async () => {
    const app = createApp(loadEnvironment({ LOG_LEVEL: 'silent' }));
    failure(await request(app).get(me).set('Authorization', `Bearer ${jwt()}`), 401, 'UNAUTHORIZED');
    failure(await request(app).post(login).send({ identityId: 'ngo-admin' }), 404, 'NOT_FOUND');
  });
});

describe('RBAC, tenant scope and resource ownership middleware', () => {
  function guarded(middleware: RequestHandler, path = '/protected', authenticate = true) {
    const fixture = cognitoApp();
    const app = express(); app.use(requestId);
    if (authenticate) app.use(requireAuth(fixture.service, fixture.logger));
    app.get(path, middleware, (_req, res) => res.json({ success: true }));
    app.use(errorHandler(fixture.logger));
    return { ...fixture, guardedApp: app };
  }
  it.each([
    ['NGO Admin', 'NGO_ADMIN'], ['Shelter Manager', 'SHELTER_MANAGER'], ['Volunteer', 'VOLUNTEER'],
    ['Donor', 'DONOR'], ['NGO_ADMIN', 'NGO_ADMIN'], ['SHELTER_MANAGER', 'SHELTER_MANAGER'], ['VOLUNTEER', 'VOLUNTEER'], ['DONOR', 'DONOR'],
  ] as const)('normalizes stored role %s', (stored, canonical) => { expect(normalizeRole(stored)).toBe(canonical); });
  it.each([
    ['cognito-admin', 200], ['cognito-manager', 403], ['cognito-volunteer', 403], ['cognito-donor', 403],
  ] as const)('limits admin authorization for %s', async (sub, status) => {
    const { guardedApp } = guarded(requireRoles('NGO_ADMIN'));
    expect((await request(guardedApp).get('/protected').set('Authorization', `Bearer ${jwt({ sub })}`)).status).toBe(status);
  });
  it.each([
    ['cognito-manager', 'SHELTER_MANAGER'], ['cognito-volunteer', 'VOLUNTEER'], ['cognito-donor', 'DONOR'],
  ] as const)('allows explicitly authorized role %s', async (sub, role) => {
    const { guardedApp } = guarded(requireRoles(role));
    expect((await request(guardedApp).get('/protected').set('Authorization', `Bearer ${jwt({ sub })}`)).status).toBe(200);
  });
  it('blocks foreign organizations for admins as well as regular users', async () => {
    const { guardedApp } = guarded(requireOrganizationAccess(), '/org/:organizationId');
    expect((await request(guardedApp).get(`/org/${DEMO_ORGANIZATION_ID}`).set('Authorization', `Bearer ${jwt()}`)).status).toBe(200);
    failure(await request(guardedApp).get('/org/OTHER-ORG').set('Authorization', `Bearer ${jwt()}`), 403, 'FORBIDDEN');
    failure(await request(guardedApp).get('/org/invalid%23id').set('Authorization', `Bearer ${jwt()}`), 400, 'INVALID_REQUEST');
  });
  it('only allows the resource owner by default, with an explicit tenant-local admin override', async () => {
    const loader = async () => ({ organizationId: DEMO_ORGANIZATION_ID, ownerUserId: 'USR-V1' });
    const { guardedApp } = guarded(requireResourceOwnership(loader));
    expect((await request(guardedApp).get('/protected').set('Authorization', `Bearer ${jwt({ sub: 'cognito-volunteer' })}`)).status).toBe(200);
    failure(await request(guardedApp).get('/protected').set('Authorization', `Bearer ${jwt()}`), 404, 'RESOURCE_UNAVAILABLE');
    const admin = guarded(requireResourceOwnership(loader, { allowOrganizationAdmins: true }));
    expect((await request(admin.guardedApp).get('/protected').set('Authorization', `Bearer ${jwt()}`)).status).toBe(200);
  });
  it.each(['missing', 'foreign', 'different-owner'])('conceals %s resources with the same 404', async (kind) => {
    const { guardedApp } = guarded(requireResourceOwnership(async () => kind === 'missing' ? undefined : {
      organizationId: kind === 'foreign' ? 'OTHER' : DEMO_ORGANIZATION_ID, ownerUserId: 'USR-OTHER',
    }, { allowOrganizationAdmins: kind === 'foreign' }));
    failure(await request(guardedApp).get('/protected').set('Authorization', `Bearer ${jwt({ sub: kind === 'foreign' ? 'cognito-admin' : 'cognito-donor' })}`), 404, 'RESOURCE_UNAVAILABLE');
  });
  it('requires authentication for each authorization middleware', async () => {
    for (const middleware of [requireRoles('NGO_ADMIN'), requireOrganizationAccess(), requireResourceOwnership(async () => undefined)]) {
      const { guardedApp } = guarded(middleware, '/protected', false);
      failure(await request(guardedApp).get('/protected'), 401, 'UNAUTHORIZED');
    }
  });
  it('enforces additional endpoint scopes', async () => {
    const fixture = cognitoApp(); const app = express(); app.use(requestId);
    app.get('/scoped', requireAuth(fixture.service, fixture.logger, ['extra:scope']), (_req, res) => res.sendStatus(200));
    app.use(errorHandler(fixture.logger));
    failure(await request(app).get('/scoped').set('Authorization', `Bearer ${jwt()}`), 403, 'FORBIDDEN');
  });
});

describe('isolated local demo authentication', () => {
  it.each([
    ['ngo-admin', 'NGO_ADMIN', 'USR-ADMIN'], ['shelter-manager', 'SHELTER_MANAGER', 'USR-MANAGER'],
    ['volunteer', 'VOLUNTEER', 'USR-V1'], ['donor', 'DONOR', 'USR-DONOR'],
  ] as const)('authenticates predefined synthetic identity %s', async (identityId, role, userId) => {
    const { app } = demoApp();
    const loggedIn = await request(app).post(login).send({ identityId });
    expect(loggedIn.status).toBe(200);
    expect(loggedIn.body.data).toMatchObject({ tokenType: 'Bearer', expiresIn: 300, profile: { id: userId, role } });
    const response = await request(app).get(me).set('Authorization', `Bearer ${loggedIn.body.data.accessToken}`);
    expect(response.body.data.role).toBe(role); expect(response.status).toBe(200);
    expect(loggedIn.headers['cache-control']).toBe('no-store');
  });
  it.each([
    {}, { identityId: 'arbitrary' }, { identityId: 'donor', role: 'NGO_ADMIN' },
    { identityId: 'volunteer', organizationId: 'OTHER' }, { userId: 'USR-ADMIN' }, { identityId: 'donor', password: 'sensitive' },
  ])('rejects unknown fields, arbitrary users and role manipulation', async (body) => {
    const { app } = demoApp();
    const response = await request(app).post(login).send(body);
    failure(response, 400, 'INVALID_REQUEST');
    expect(JSON.stringify(response.body)).not.toContain('sensitive');
  });
  it('requires synthetic records and active membership, including at login', async () => {
    const { app, users } = demoApp();
    users.set('USR-ADMIN', { ...users.get('USR-ADMIN')!, isDemo: false });
    failure(await request(app).post(login).send({ identityId: 'ngo-admin' }), 403, 'FORBIDDEN');
    users.set('USR-V1', { ...users.get('USR-V1')!, status: 'INACTIVE' });
    failure(await request(app).post(login).send({ identityId: 'volunteer' }), 403, 'FORBIDDEN');
  });
  it('rejects expired, tampered and differently signed demo tokens', async () => {
    const { app, config } = demoApp();
    const expired = createDemoToken('ngo-admin', config.DEMO_TOKEN_SIGNING_KEY!, 60, 1);
    const alternate = createDemoToken('ngo-admin', signingKey(), 300);
    const token = createDemoToken('ngo-admin', config.DEMO_TOKEN_SIGNING_KEY!, 300);
    const [header, body, signature] = token.split('.');
    const edited = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body!, 'base64url').toString()), sub: 'donor' })).toString('base64url');
    for (const invalid of [expired, alternate, `${header}.${edited}.${signature}`]) {
      failure(await request(app).get(me).set('Authorization', `Bearer ${invalid}`), 401, 'UNAUTHORIZED');
    }
  });
  it('rejects unsigned algorithms even with the correct local HMAC', async () => {
    const { app, config } = demoApp();
    const original = createDemoToken('ngo-admin', config.DEMO_TOKEN_SIGNING_KEY!, 300).split('.');
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const input = `${header}.${original[1]}`;
    const signature = createHmac('sha256', Buffer.from(config.DEMO_TOKEN_SIGNING_KEY!, 'base64')).update(input).digest('base64url');
    failure(await request(app).get(me).set('Authorization', `Bearer ${input}.${signature}`), 401, 'UNAUTHORIZED');
  });
  it('rejects a Cognito token in demo mode', async () => {
    const { app } = demoApp();
    failure(await request(app).get(me).set('Authorization', `Bearer ${jwt()}`), 401, 'UNAUTHORIZED');
  });
  it('never exposes demo login or accepts local tokens in production', async () => {
    const { app } = cognitoApp({ NODE_ENV: 'production' });
    failure(await request(app).post(login).send({ identityId: 'ngo-admin' }), 404, 'NOT_FOUND');
    failure(await request(app).get(me).set('Authorization', `Bearer ${createDemoToken('ngo-admin', signingKey(), 300)}`), 401, 'UNAUTHORIZED');
  });
  it('rejects DNS-rebinding Host values instead of trusting forwarded headers', async () => {
    const { app } = demoApp();
    failure(await request(app).post(login).set('Host', 'untrusted.example').send({ identityId: 'ngo-admin' }), 403, 'FORBIDDEN');
    expect((await request(app).post(login).set('X-Forwarded-Host', 'untrusted.example').send({ identityId: 'donor' })).status).toBe(200);
  });
  it('limits login attempts and prevents forwarding-header rate-limit bypass', async () => {
    const { app } = demoApp({ DEMO_LOGIN_RATE_LIMIT_PER_MINUTE: '1' });
    expect((await request(app).post(login).send({ identityId: 'donor' })).status).toBe(200);
    const response = await request(app).post(login).set('X-Forwarded-For', '203.0.113.11').send({ identityId: 'ngo-admin' });
    failure(response, 429, 'RATE_LIMITED'); expect(response.headers['retry-after']).toBeTruthy();
    expect((await request(app).get('/api/v1/health')).status).toBe(200);
  });
  it('rate limits unauthenticated protected requests', async () => {
    const { app } = cognitoApp({ AUTH_RATE_LIMIT_PER_MINUTE: '1' });
    failure(await request(app).get(me), 401, 'UNAUTHORIZED');
    failure(await request(app).get(me), 429, 'RATE_LIMITED');
  });
  it('never logs a login token, signing key or request body', async () => {
    const { app, logger, config } = demoApp();
    const response = await request(app).post(login).send({ identityId: 'ngo-admin' });
    const token = response.body.data.accessToken;
    await request(app).get(me).set('Authorization', `Bearer ${token}`);
    const logs = JSON.stringify(logger.info.mock.calls);
    expect(logs).not.toContain(token); expect(logs).not.toContain(config.DEMO_TOKEN_SIGNING_KEY!);
    expect(logs).not.toContain('ngo-admin');
  });
});

describe('authentication startup configuration', () => {
  it.each([
    { AUTH_MODE: 'demo' }, { AUTH_MODE: 'demo', LOCAL_DEMO_AUTH_ENABLED: 'true' },
    { AUTH_MODE: 'demo', LOCAL_DEMO_AUTH_ENABLED: 'true', DEMO_TOKEN_SIGNING_KEY: signingKey() },
    { AUTH_MODE: 'demo', NODE_ENV: 'test', LOCAL_DEMO_AUTH_ENABLED: 'true', DEMO_TOKEN_SIGNING_KEY: signingKey(), DYNAMODB_ENDPOINT: 'http://localhost:8001' },
    { AUTH_MODE: 'disabled', LOCAL_DEMO_AUTH_ENABLED: 'true' }, { AUTH_MODE: 'disabled', DEMO_TOKEN_SIGNING_KEY: signingKey() },
    { AUTH_MODE: 'cognito' }, { AUTH_MODE: 'cognito', COGNITO_USER_POOL_ID: 'ap-south-1_OfflineTests' },
    { NODE_ENV: 'production' }, { AUTH_MODE: 'demo', NODE_ENV: 'production' },
    { LOCAL_DEMO_AUTH_ENABLED: 'yes' }, { DEMO_TOKEN_SIGNING_KEY: 'unsafe-short-value' },
    { AUTH_MODE: 'unknown' }, { AUTH_RATE_LIMIT_PER_MINUTE: '0' }, { DEMO_TOKEN_TTL_SECONDS: '3600' },
  ])('rejects incomplete or unsafe configuration', (source) => {
    expect(() => loadEnvironment(source)).toThrow('Invalid environment configuration:');
  });
  it('rejects demo mode in Lambda even with development NODE_ENV', () => {
    expect(() => demoConfig({ AWS_LAMBDA_FUNCTION_NAME: 'deployed-function' })).toThrow();
    expect(() => demoConfig({ AWS_EXECUTION_ENV: 'AWS_Lambda_nodejs24.x' })).toThrow();
  });
  it('does not echo invalid signing secrets in configuration errors', () => {
    const secret = 'sensitive-invalid-key';
    try { loadEnvironment({ DEMO_TOKEN_SIGNING_KEY: secret }); throw new Error('Expected rejection'); }
    catch (error) { expect((error as Error).message).not.toContain(secret); }
  });
  it('supports configured Cognito mode and unconfigured fail-closed local startup', () => {
    expect(cognitoConfig({ NODE_ENV: 'production' }).AUTH_MODE).toBe('cognito');
    expect(loadEnvironment({}).AUTH_MODE).toBe('disabled');
  });
});
