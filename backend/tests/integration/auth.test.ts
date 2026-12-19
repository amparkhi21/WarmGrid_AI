import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { createDynamoDBDocumentClient } from '../../src/config/dynamodb';
import { localConfiguration, waitForDatabase } from '../../src/database/local';
import { setupTable } from '../../src/database/table';
import { seedDemoData } from '../../src/database/seed';
import { verifyDemoData } from '../../src/database/verify';
import { authDemoUsers, seedAuthDemoUsers } from '../../src/database/auth-demo';
import { DEMO_ORGANIZATION_ID } from '../../src/database/demo-data';
import { createRepositories } from '../../src/repositories';
import { IdentityRepository, identityKey } from '../../src/repositories/identity-repository';
import { AuthService } from '../../src/auth/service';
import { createCognitoTokenVerifier } from '../../src/auth/cognito';
import { createDemoToken } from '../../src/auth/demo-token';
import { createApp } from '../../src/app';
import { requireAuth, requireOrganizationAccess, requireResourceOwnership, requireRoles } from '../../src/middleware/auth';
import { requestId } from '../../src/middleware/request-id';
import { errorHandler } from '../../src/middleware/error-handler';
import { cognitoConfig, demoConfig, issuer, jwt, jwks, signingKey } from '../helpers/auth';

const local = localConfiguration({ ...process.env, NODE_ENV: 'test',
  DYNAMODB_ENDPOINT: process.env.DYNAMODB_TEST_ENDPOINT ?? 'http://127.0.0.1:8001' });
const client = createDynamoDBDocumentClient(local);
const table = `warmgrid-test-auth-${randomUUID()}`;
const repos = createRepositories(client, table, DEMO_ORGANIZATION_ID);
const identities = new IdentityRepository(client, table);
const logger = { info: vi.fn(), error: vi.fn() };
const subjects = { 'cognito-admin': 'USR-ADMIN', 'cognito-manager': 'USR-MANAGER', 'cognito-volunteer': 'USR-V1', 'cognito-donor': 'USR-DONOR' };
const me = '/api/v1/auth/me', permissions = '/api/v1/auth/permissions', login = '/api/v1/auth/demo-login';
let adminSnapshot: unknown, volunteerSnapshot: unknown;

function cognito(overrides: NodeJS.ProcessEnv = {}) {
  const config = cognitoConfig({ DYNAMODB_ENDPOINT: local.DYNAMODB_ENDPOINT!, DYNAMODB_TABLE_NAME: table, ...overrides });
  const service = new AuthService(config, { store: identities, verifier: createCognitoTokenVerifier(config, jwks) });
  return { app: createApp(config, logger, service), service };
}
function demo() {
  const config = demoConfig({ DYNAMODB_ENDPOINT: local.DYNAMODB_ENDPOINT!, DYNAMODB_TABLE_NAME: table });
  return createApp(config, logger, new AuthService(config, { store: identities }));
}
beforeAll(async () => {
  console.info(`Auth integration table retained: ${table}`);
  await waitForDatabase(client, 3);
  await setupTable(client, table);
  await seedDemoData(client, table);
  adminSnapshot = await repos.users.get('USR-ADMIN'); volunteerSnapshot = await repos.users.get('USR-V1');
  await seedAuthDemoUsers(client, table);
  for (const [subject, userId] of Object.entries(subjects)) {
    await identities.bindProvisionedIdentity({ issuer, subject, organizationId: DEMO_ORGANIZATION_ID, userId });
  }
});
afterAll(() => client.destroy());

describe('authentication with real isolated DynamoDB Local fixtures', () => {
  it('adds only two synthetic identities without changing the Phase 02 users', async () => {
    expect(await repos.users.get('USR-ADMIN')).toEqual(adminSnapshot);
    expect(await repos.users.get('USR-V1')).toEqual(volunteerSnapshot);
    expect(await repos.users.all()).toHaveLength(11);
    expect((await repos.users.get('USR-MANAGER'))?.role).toBe('SHELTER_MANAGER');
    expect((await repos.users.get('USR-DONOR'))?.role).toBe('DONOR');
  });
  it('repeats auth seeding idempotently, including concurrent invocations', async () => {
    const results = await Promise.all([seedAuthDemoUsers(client, table), seedAuthDemoUsers(client, table)]);
    expect(results).toEqual([{ inserted: 0, existing: 2 }, { inserted: 0, existing: 2 }]);
    expect(await repos.users.all()).toHaveLength(11);
  });
  it('maps verified subjects with strongly consistent bindings and does not expose mapping fields', async () => {
    const binding = await identities.getBinding(issuer, 'cognito-admin');
    expect(binding).toEqual({ issuer, subject: 'cognito-admin', organizationId: DEMO_ORGANIZATION_ID, userId: 'USR-ADMIN' });
    const response = await request(cognito().app).get(me).set('Authorization', `Bearer ${jwt()}`);
    expect(response.status).toBe(200);
    expect(response.body.data.id).toBe('USR-ADMIN');
    const profile = JSON.stringify(response.body);
    for (const field of ['subject', 'issuer', 'PK', 'SK', 'version', 'createdAt']) expect(profile).not.toContain(`"${field}"`);
  });
  it.each([
    ['cognito-admin', 'NGO_ADMIN'], ['cognito-manager', 'SHELTER_MANAGER'],
    ['cognito-volunteer', 'VOLUNTEER'], ['cognito-donor', 'DONOR'],
  ])('resolves the trusted role and permissions for %s', async (subject, role) => {
    const response = await request(cognito().app).get(permissions).set('Authorization', `Bearer ${jwt({ sub: subject })}`);
    expect(response.status).toBe(200); expect(response.body.data.role).toBe(role);
    expect(response.body.data.permissions).toContain('profile:read:self');
    if (role !== 'NGO_ADMIN') expect(response.body.data.permissions).not.toContain('users:manage');
  });
  it.each(['ngo-admin', 'shelter-manager', 'volunteer', 'donor'])('logs in synthetic demo identity %s against database records', async (identityId) => {
    const app = demo();
    const result = await request(app).post(login).send({ identityId });
    expect(result.status).toBe(200);
    const response = await request(app).get(me).set('Authorization', `Bearer ${result.body.data.accessToken}`);
    expect(response.status).toBe(200); expect(response.body.data.isDemo).toBe(true);
    expect(response.body.data.organization.id).toBe(DEMO_ORGANIZATION_ID);
  });
  it('does not provision an identity from client-supplied role, email or organization', async () => {
    const before = await repos.users.all();
    expect((await request(demo()).post(login).send({ identityId: 'donor', role: 'NGO_ADMIN' })).status).toBe(400);
    expect((await request(cognito().app).get(me).set('Authorization', `Bearer ${jwt({ sub: 'unmapped', email: 'admin@warmgrid.example', role: 'NGO_ADMIN', organizationId: DEMO_ORGANIZATION_ID })}`)).status).toBe(403);
    expect(await identities.getBinding(issuer, 'unmapped')).toBeUndefined();
    expect(await repos.users.all()).toEqual(before);
  });
  it('rejects disabled users immediately even for an already-issued signed token', async () => {
    const user = (await repos.users.get('USR-V1'))!; const token = jwt({ sub: 'cognito-volunteer' });
    const updated = await repos.users.replace({ ...user, status: 'INACTIVE' }, user.version);
    try {
      expect((await request(cognito().app).get(me).set('Authorization', `Bearer ${token}`)).status).toBe(403);
      expect((await request(demo()).post(login).send({ identityId: 'volunteer' })).status).toBe(403);
    } finally { await repos.users.replace({ ...updated, status: 'ACTIVE' }, updated.version); }
  });
  it('rejects an inactive organization without changing memberships', async () => {
    const org = (await repos.organizations.get(DEMO_ORGANIZATION_ID))!;
    const updated = await repos.organizations.replace({ ...org, status: 'INACTIVE' }, org.version);
    try { expect((await request(cognito().app).get(me).set('Authorization', `Bearer ${jwt()}`)).status).toBe(403); }
    finally { await repos.organizations.replace({ ...updated, status: 'ACTIVE' }, updated.version); }
  });
  it('rejects archived users and revoked identity bindings', async () => {
    const donor = (await repos.users.get('USR-DONOR'))!;
    const archived = { ...donor, id: 'USR-ARCHIVED' };
    await repos.users.create(archived);
    await identities.bindProvisionedIdentity({ issuer, subject: 'archived-user', organizationId: DEMO_ORGANIZATION_ID, userId: archived.id });
    await repos.users.archive(archived.id, 1);
    expect((await request(cognito().app).get(me).set('Authorization', `Bearer ${jwt({ sub: 'archived-user' })}`)).status).toBe(403);
    await identities.bindProvisionedIdentity({ issuer, subject: 'revoked-binding', organizationId: DEMO_ORGANIZATION_ID, userId: donor.id });
    await client.send(new UpdateCommand({ TableName: table, Key: identityKey(issuer, 'revoked-binding'),
      UpdateExpression: 'SET #s = :inactive', ExpressionAttributeNames: { '#s': 'status' }, ExpressionAttributeValues: { ':inactive': 'INACTIVE' } }));
    expect((await request(cognito().app).get(me).set('Authorization', `Bearer ${jwt({ sub: 'revoked-binding' })}`)).status).toBe(403);
  });
  it('checks admin roles and organization scope loaded from the database', async () => {
    const { service } = cognito(); const app = express(); app.use(requestId);
    app.get('/guard/:organizationId', requireAuth(service, logger), requireRoles('NGO_ADMIN'), requireOrganizationAccess(), (_req, res) => res.sendStatus(200));
    app.use(errorHandler(logger));
    expect((await request(app).get(`/guard/${DEMO_ORGANIZATION_ID}`).set('Authorization', `Bearer ${jwt()}`)).status).toBe(200);
    expect((await request(app).get('/guard/OTHER-ORG').set('Authorization', `Bearer ${jwt()}`)).status).toBe(403);
    expect((await request(app).get(`/guard/${DEMO_ORGANIZATION_ID}`).set('Authorization', `Bearer ${jwt({ sub: 'cognito-donor', 'cognito:groups': ['NGO_ADMIN'] })}`)).status).toBe(403);
  });
  it('enforces resource ownership with tenant-bound database loading', async () => {
    const { service } = cognito(); const app = express(); app.use(requestId);
    app.get('/owned/:userId', requireAuth(service, logger), requireResourceOwnership(async (req, context) => {
      const scoped = createRepositories(client, table, context.organizationId);
      const user = await scoped.users.get(String(req.params.userId));
      return user ? { organizationId: user.organizationId, ownerUserId: user.id } : undefined;
    }), (_req, res) => res.sendStatus(200)); app.use(errorHandler(logger));
    expect((await request(app).get('/owned/USR-DONOR').set('Authorization', `Bearer ${jwt({ sub: 'cognito-donor' })}`)).status).toBe(200);
    expect((await request(app).get('/owned/USR-ADMIN').set('Authorization', `Bearer ${jwt({ sub: 'cognito-donor' })}`)).status).toBe(404);
    expect((await request(app).get('/owned/USR-NONEXISTENT').set('Authorization', `Bearer ${jwt({ sub: 'cognito-donor' })}`)).status).toBe(404);
  });
  it('does not allow a subject binding to be reassigned to another user', async () => {
    const binding = { issuer, subject: 'cognito-admin', organizationId: DEMO_ORGANIZATION_ID, userId: 'USR-ADMIN' };
    expect(await identities.bindProvisionedIdentity(binding)).toBe(false);
    await expect(identities.bindProvisionedIdentity({ ...binding, userId: 'USR-DONOR' })).rejects.toThrow('already bound');
    expect(await identities.getBinding(issuer, 'cognito-admin')).toEqual(binding);
  });
  it('does not bind nonexistent users or a nonexistent organization', async () => {
    await expect(identities.bindProvisionedIdentity({ issuer, subject: 'bad-user', organizationId: DEMO_ORGANIZATION_ID, userId: 'MISSING' })).rejects.toThrow();
    await expect(identities.bindProvisionedIdentity({ issuer, subject: 'bad-org', organizationId: 'MISSING-ORG', userId: 'USR-ADMIN' })).rejects.toThrow();
    expect(await identities.getBinding(issuer, 'bad-user')).toBeUndefined();
    expect(await identities.getBinding(issuer, 'bad-org')).toBeUndefined();
  });
  it('never accepts demo tokens or exposes demo login in production configuration', async () => {
    const config = cognitoConfig({ NODE_ENV: 'production', DYNAMODB_TABLE_NAME: table });
    const service = new AuthService(config, { store: identities, verifier: createCognitoTokenVerifier(config, jwks) });
    const app = createApp(config, logger, service);
    expect((await request(app).post(login).send({ identityId: 'ngo-admin' })).status).toBe(404);
    expect((await request(app).get(me).set('Authorization', `Bearer ${createDemoToken('ngo-admin', signingKey(), 300)}`)).status).toBe(401);
  });
  it('preserves the original dataset ledger and public health behavior', async () => {
    const report = await verifyDemoData(client, table);
    expect(report.counts.User).toBe(11);
    expect(report.totals).toEqual({ received: 1270, available: 1060, reserved: 80, inTransit: 60, distributed: 70 });
    expect((await request(cognito().app).get('/api/v1/health')).status).toBe(200);
  });
  it('preserves a non-demo user that collides with an additive demo identity', async () => {
    const collisionTable = `${table}-collision`; await setupTable(client, collisionTable); await seedDemoData(client, collisionTable);
    const collisionRepos = createRepositories(client, collisionTable, DEMO_ORGANIZATION_ID);
    const real = { ...authDemoUsers()[0]!, isDemo: false };
    await collisionRepos.users.create(real);
    await expect(seedAuthDemoUsers(client, collisionTable)).rejects.toThrow('collision');
    expect(await collisionRepos.users.get(real.id)).toEqual(real);
    expect(await collisionRepos.users.get('USR-DONOR')).toBeUndefined();
  });
});
