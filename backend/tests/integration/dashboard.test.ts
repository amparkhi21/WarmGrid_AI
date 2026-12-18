import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app';
import { AuthService } from '../../src/auth/service';
import type { AuthContext } from '../../src/auth/types';
import { rolePermissions } from '../../src/auth/roles';
import { createDynamoDBDocumentClient } from '../../src/config/dynamodb';
import { localConfiguration, waitForDatabase } from '../../src/database/local';
import { setupTable } from '../../src/database/table';
import { seedDemoData } from '../../src/database/seed';
import { seedAuthDemoUsers } from '../../src/database/auth-demo';
import { seedDemoManagerAssignment } from '../../src/database/management-demo';
import { createRepositories } from '../../src/repositories';
import { DashboardRepository } from '../../src/repositories/dashboard-repository';
import { IdentityRepository } from '../../src/repositories/identity-repository';
import { entityKey } from '../../src/repositories/keys';
import { DashboardDataLoader } from '../../src/services/dashboard-data';
import { DashboardService } from '../../src/services/dashboard-service';
import { AllocationService } from '../../src/services/allocation-service';
import { DeliveryService } from '../../src/services/delivery-service';
import { DonationService, requestFingerprint } from '../../src/services/donation-service';
import { demoConfig } from '../helpers/auth';

const local = localConfiguration({ ...process.env, NODE_ENV: 'test', DYNAMODB_ENDPOINT: process.env.DYNAMODB_TEST_ENDPOINT ?? 'http://127.0.0.1:8001' });
const table = `warmgrid-test-dashboard-${randomUUID()}`, org = 'NGO-DEMO-001';
const config = demoConfig({ DYNAMODB_ENDPOINT: local.DYNAMODB_ENDPOINT!, DYNAMODB_TABLE_NAME: table, AUTH_RATE_LIMIT_PER_MINUTE: '6000',
  DEMO_LOGIN_RATE_LIMIT_PER_MINUTE: '100', DASHBOARD_RATE_LIMIT_PER_MINUTE: '600', AI_ENGINE_ENABLED: 'false', DASHBOARD_TIMEOUT_MS: '15000' });
const client = createDynamoDBDocumentClient(config), repos = createRepositories(client, table, org), auth = new AuthService(config, { store: new IdentityRepository(client, table) });
const loader = new DashboardDataLoader(config, (tenant, signal) => new DashboardRepository(client, table, tenant, signal)), service = new DashboardService(config, { loader });
const app = createApp(config, undefined, auth, undefined, undefined, undefined, undefined, undefined, service), tokens: Record<string, string> = {};
let admin: AuthContext;
const get = (path = '/dashboard', role = 'ngo-admin') => request(app).get(`/api/v1${path}`).set('Authorization', `Bearer ${tokens[role]}`);
async function tableHash() {
  // This scan is test-only, against this generated, validated loopback table.
  expect(table.startsWith('warmgrid-test-')).toBe(true); const rows: Record<string, unknown>[] = []; let cursor: Record<string, unknown> | undefined;
  do { const page = await client.send(new ScanCommand({ TableName: table, ConsistentRead: true, ...(cursor ? { ExclusiveStartKey: cursor } : {}) })); rows.push(...page.Items ?? []); cursor = page.LastEvaluatedKey; } while (cursor);
  return requestFingerprint(rows.sort((a, b) => `${a.PK}/${a.SK}`.localeCompare(`${b.PK}/${b.SK}`)));
}
beforeAll(async () => {
  console.info(`Dashboard integration table retained: ${table}`); await waitForDatabase(client, 3); await setupTable(client, table); await seedDemoData(client, table); await seedAuthDemoUsers(client, table); await seedDemoManagerAssignment(client, config);
  const source = (await repos.donations.get('DN-1'))!; await repos.donations.create({ ...source, id: 'DN-DASH-OWN', donorId: 'USR-DONOR', quantity: 7, status: 'PENDING', createdAt: source.createdAt, updatedAt: source.createdAt });
  const foreign = createRepositories(client, table, 'FOREIGN-ORG');
  const centre = (await repos.collectionCentres.get('CC-1'))!; await foreign.collectionCentres.create({ ...centre, organizationId: 'FOREIGN-ORG', id: 'CC-FOREIGN' });
  const shelter = (await repos.shelters.get('SH-101'))!; await foreign.shelters.create({ ...shelter, organizationId: 'FOREIGN-ORG', id: 'SH-FOREIGN' });
  for (const identityId of ['ngo-admin', 'shelter-manager', 'volunteer', 'donor']) {
    const login = await request(app).post('/api/v1/auth/demo-login').send({ identityId }); expect(login.status).toBe(200); tokens[identityId] = login.body.data.accessToken;
  }
  admin = await auth.authenticate(tokens['ngo-admin']!);
});
afterAll(() => client.destroy());
describe('Phase 10 real DynamoDB read models and permission boundaries', () => {
  it('returns real inventory totals and per-resource metrics for the administrator', async () => {
    const r = await get(); expect(r.status).toBe(200); expect(r.body.data.summary.inventory.totals).toEqual({ received: 1270, available: 1060, reserved: 80, inTransit: 60, distributed: 70 });
    expect(r.body.data.summary.impact.resources.find((r: { resourceType: string }) => r.resourceType === 'BLANKET')).toMatchObject({ required: 540, fulfilled: 70, confirmedIncoming: 140, outstandingDemand: 330 });
  });
  it('uses the real database assignment and masks unassigned or foreign shelters', async () => {
    const r = await get('/dashboard', 'shelter-manager'); expect(r.status).toBe(200); expect(r.body.data.records.items.map((s: { id: string }) => s.id)).toEqual(['SH-105']);
    for (const id of ['SH-101', 'SH-FOREIGN', 'MISSING']) expect((await get(`/dashboard?shelterId=${id}`, 'shelter-manager')).status).toBe(404);
    expect(JSON.stringify(r.body)).not.toMatch(/SH-101|CC-FOREIGN|DN-1|VOL-1/);
  });
  it('returns donor-owned rows only, without matching anonymous donations by display name', async () => {
    const r = await get('/dashboard', 'donor'); expect(r.status).toBe(200); expect(r.body.data.records.items.map((d: { id: string }) => d.id)).toEqual(['DN-DASH-OWN']); expect(r.body.data.summary.counts.total).toBe(1);
    expect(JSON.stringify(r.body)).not.toMatch(/DN-1"|DN-2"|SH-101|Fictional Demo Donor/);
  });
  it('returns the verified volunteer profile, own in-transit delivery and custody-safe actions', async () => {
    const r = await get('/dashboard', 'volunteer'); expect(r.status).toBe(200); expect(r.body.data.profile.id).toBe('VOL-1'); expect(r.body.data.records.items.map((d: { deliveryId: string }) => d.deliveryId)).toEqual(['DL-2']);
    expect(r.body.data.records.items[0].nextActions).toContain('REQUEST_COMPLETION_CONFIRMATION'); expect(r.body.data.opportunities).toEqual([]);
    expect((await get('/dashboard?collectionCentreId=CC-3', 'volunteer')).status).toBe(404);
  });
  it('rejects unauthenticated and unauthorized role requests before organization analytics', async () => {
    expect((await request(app).get('/api/v1/dashboard')).status).toBe(401);
    for (const role of ['donor', 'volunteer', 'shelter-manager']) expect((await get('/analytics/overview', role)).status).toBe(403);
    expect((await get('/dashboard?organizationId=FOREIGN-ORG', 'donor')).status).toBe(400);
    expect((await get('/analytics/inventory?collectionCentreId=CC-FOREIGN')).status).toBe(404);
  });
  it('supports resource/centre filters and UTC timestamps for Kolkata reporting boundaries', async () => {
    const r = await get('/analytics/inventory?resourceType=BLANKET&collectionCentreId=CC-1&startDate=2026-12-01&endDate=2026-12-01'); expect(r.status).toBe(200);
    expect(r.body.data.result.totals).toEqual({ received: 500, available: 390, reserved: 80, inTransit: 0, distributed: 30 }); expect(r.body.data.metadata.period.start).toBe('2026-11-30T18:30:00.000Z');
    expect((await get('/analytics/trends?startDate=2026-12-10&endDate=2026-12-01')).status).toBe(400);
  });
  it('does not manufacture historical data or percentages for unsupported resource units', async () => {
    const r = await get('/analytics/trends'); expect(r.status).toBe(200); expect(r.body.data.result.historicalInventory.value).toBeNull(); expect(r.body.data.charts.find((c: { id: string }) => c.id === 'donations-received').completeness).toBe('PARTIAL');
    const other = await get('/analytics/impact?resourceType=OTHER'); expect(other.body.data.result.resources[0].fulfilment.reason).toBe('OTHER_UNIT_COMPATIBILITY_UNKNOWN');
  });
  it('supports real alert summaries, filters and cursor pagination without persistent alert records', async () => {
    const r = await get('/alerts?limit=2&severity=HIGH'); expect(r.status).toBe(200); expect(r.body.data.nextCursor).toBeTruthy();
    const second = await get(`/alerts?limit=2&severity=HIGH&cursor=${r.body.data.nextCursor}`); expect(second.status).toBe(200); expect(second.body.data.items[0].id).not.toBe(r.body.data.items[0].id);
    const summary = await get('/alerts/summary?severity=HIGH'); expect(summary.body.data.summary.total).toBe(r.body.data.totalCount);
  });
  it('does not change any entity, guard, audit, event or identity row during concurrent reports', async () => {
    const before = await tableHash(); const paths = ['/dashboard', '/dashboard/activity', '/alerts', '/analytics/impact', '/analytics/trends', '/dashboard/ai'];
    const rs = await Promise.all(paths.map(p => get(p))); expect(rs.map(r => r.status)).toEqual(paths.map(() => 200)); expect(await tableHash()).toBe(before);
  });
  it('returns disabled AI and real connection-failure state without stopping any service', async () => {
    expect((await get('/dashboard/ai')).body.data.result.availability).toBe('DISABLED');
    const unavailableConfig = { ...config, AI_ENGINE_ENABLED: true, AI_ENGINE_URL: 'http://127.0.0.1:1', AI_ENGINE_MAX_RETRIES: 0 };
    const reporting = new DashboardService(unavailableConfig, { loader });
    const failed = createApp(unavailableConfig, undefined, auth, undefined, undefined, undefined, undefined, undefined, reporting);
    const r = await request(failed).get('/api/v1/dashboard/ai').set('Authorization', `Bearer ${tokens['ngo-admin']}`); expect(r.status).toBe(200); expect(r.body.data.result.availability).toBe('UNAVAILABLE'); expect(r.body.data.result.riskDistribution).toMatchObject({ Low: 0, Unknown: 5 });
    expect((await request(failed).get('/api/v1/dashboard').set('Authorization', `Bearer ${tokens['ngo-admin']}`)).status).toBe(200);
  });
  it('revalidates assignment changes between requests instead of caching authorization', async () => {
    const base = (await repos.shelters.get('SH-105'))!, id = `SH-${randomUUID()}`; const own = await repos.shelters.create({ ...base, id, version: 1, createdAt: base.createdAt, updatedAt: base.createdAt });
    expect((await get(`/dashboard?shelterId=${id}`, 'shelter-manager')).status).toBe(200);
    await repos.shelters.replace({ ...own, assignedManagerId: null }, 1); expect((await get(`/dashboard?shelterId=${id}`, 'shelter-manager')).status).toBe(404);
  });
  it('paginates beyond DynamoDB page boundaries and prevents cursor role reuse', async () => {
    const base = (await repos.donations.get('DN-DASH-OWN'))!;
    for (let i = 0; i < 105; i++) await repos.donations.create({ ...base, id: `DN-DASH-PAGE-${i}` });
    const r = await get('/dashboard?limit=50', 'donor'); expect(r.status).toBe(200); expect(r.body.data.records.totalCount).toBe(106); const cursor = r.body.data.records.nextCursor;
    expect((await get(`/dashboard?limit=50&cursor=${cursor}`, 'donor')).body.data.records.items).toHaveLength(50);
    expect((await get(`/dashboard?limit=50&cursor=${cursor}`, 'shelter-manager')).status).toBe(400);
  });
  it('reports actual receipt, allocation approval, custody and completion events without mutating the workflow', async () => {
    const donationService = new DonationService(config), allocationService = new AllocationService(config), deliveryService = new DeliveryService(config);
    const donated = await donationService.create(admin, { collectionCentreId: 'CC-1', resourceType: 'BLANKET', quantity: 10, donorId: 'USR-DONOR' }, randomUUID(), 'dash-donation');
    await donationService.receive(admin, donated.record.id as string, randomUUID(), 'dash-receipt');
    const base = (await repos.shelters.get('SH-105'))!, id = `SH-${randomUUID()}`;
    const shelter = await repos.shelters.create({ ...base, id, version: 1, requirementVersion: 1, needed: 5, received: 0, requirements: [{ resourceType: 'BLANKET', requiredQuantity: 5, availableQuantity: 0 }], createdAt: base.createdAt, updatedAt: base.createdAt });
    const proposed = await allocationService.propose(admin, { shelterId: id, collectionCentreId: 'CC-1', resourceType: 'BLANKET', quantity: 5, priorityScore: 0, explanation: 'Dashboard workflow fixture' }, randomUUID(), 'dash-propose');
    const approved = await allocationService.approve(admin, proposed.record.id as string, { version: 1, requirementVersion: 1, acknowledgeRequirementChange: false }, randomUUID(), 'dash-approve');
    const v = (await repos.users.get('USR-V2'))!, volunteer: AuthContext = { ...admin, userId: v.id, role: 'VOLUNTEER', permissions: rolePermissions.VOLUNTEER,
      profile: { ...admin.profile, id: v.id, name: v.name, email: v.email, role: 'VOLUNTEER' } };
    const deliveryId = approved.record.deliveryId as string;
    const act = async (actor: AuthContext, op: 'claim' | 'pickup' | 'start-transit' | 'complete', confirm = false) => {
      const d = (await repos.deliveries.get(deliveryId))!; return deliveryService.perform(actor, deliveryId, op, { version: d.version, destinationRevision: d.destinationRevision ?? 1, confirm }, randomUUID(), `dash-${op}`);
    };
    await act(volunteer, 'claim'); await act(volunteer, 'pickup'); await act(admin, 'pickup', true); await act(volunteer, 'start-transit'); await act(volunteer, 'complete'); await act(admin, 'complete', true);
    const before = await tableHash(); const activity = await get(`/dashboard/activity?shelterId=${id}&limit=100`); expect(activity.status).toBe(200);
    const actions = activity.body.data.items.map((e: { action: string }) => e.action); expect(actions).toContain('ALLOCATION_CREATED'); expect(actions).toContain('ALLOCATION_APPROVED'); expect(actions).toContain('DELIVERY_COMPLETED');
    expect(activity.body.data.items.filter((e: { action: string }) => e.action === 'DELIVERY_COMPLETED')).toHaveLength(1);
    const trend = await get(`/analytics/trends?shelterId=${shelter.id}&resourceType=BLANKET`); const distributed = trend.body.data.charts.find((c: { id: string }) => c.id === 'resources-distributed'); expect(distributed.series[0].values.reduce((a: number, b: number) => a + b, 0)).toBe(5);
    const duration = await get(`/analytics/deliveries?shelterId=${id}`); expect(duration.body.data.result.averageDuration.value).not.toBeNull(); expect(duration.body.data.result.successRate.value).toBe(100);
    expect(await tableHash()).toBe(before); expect(JSON.stringify(activity.body)).not.toMatch(/actorUserId|correlationId|USR-V2|reason|PK|SK|@/);
  });
  it('rejects a malformed record with missing required coordinates without fabricating a location', async () => {
    const base = (await repos.shelters.get('SH-105'))!, id = `SH-${randomUUID()}`;
    await repos.shelters.create({ ...base, id, version: 1, createdAt: base.createdAt, updatedAt: base.createdAt });
    const Key = entityKey(org, 'Shelter', id);
    try {
      await client.send(new UpdateCommand({ TableName: table, Key, UpdateExpression: 'REMOVE lat', ConditionExpression: 'attribute_exists(PK)' }));
      const r = await get('/dashboard/ai'); expect(r.status).toBe(422); expect(r.body.error.code).toBe('DASHBOARD_INVALID_DATA'); expect(JSON.stringify(r.body)).not.toMatch(/stack|PK|SK|parseEntity/);
    } finally { await client.send(new UpdateCommand({ TableName: table, Key, UpdateExpression: 'SET lat = :latitude', ExpressionAttributeValues: { ':latitude': base.lat }, ConditionExpression: 'attribute_exists(PK)' })); }
    expect((await get()).status).toBe(200);
  });
});
