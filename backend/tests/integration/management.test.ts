import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app';
import { AuthService } from '../../src/auth/service';
import { createDynamoDBDocumentClient } from '../../src/config/dynamodb';
import { localConfiguration, waitForDatabase } from '../../src/database/local';
import { seedDemoData } from '../../src/database/seed';
import { seedAuthDemoUsers } from '../../src/database/auth-demo';
import { seedDemoManagerAssignment } from '../../src/database/management-demo';
import { setupTable } from '../../src/database/table';
import { DEMO_ORGANIZATION_ID } from '../../src/database/demo-data';
import { createRepositories } from '../../src/repositories';
import { IdentityRepository } from '../../src/repositories/identity-repository';
import { ManagementRepository, type ManagementChange, type ManagementStore } from '../../src/repositories/management-repository';
import { ManagementService } from '../../src/services/management-service';
import { toFrontendShelter } from '../../src/integrations/frontend-dto';
import { type Allocation, parseEntity } from '../../src/models/entities';
import { demoConfig } from '../helpers/auth';
import { centreBody, shelterBody } from '../helpers/management';

const local = localConfiguration({ ...process.env, NODE_ENV: 'test', DYNAMODB_ENDPOINT: process.env.DYNAMODB_TEST_ENDPOINT ?? 'http://127.0.0.1:8001' });
const client = createDynamoDBDocumentClient(local);
const table = `warmgrid-test-management-${randomUUID()}`;
const config = demoConfig({ DYNAMODB_ENDPOINT: local.DYNAMODB_ENDPOINT!, DYNAMODB_TABLE_NAME: table,
  AUTH_RATE_LIMIT_PER_MINUTE: '6000', DEMO_LOGIN_RATE_LIMIT_PER_MINUTE: '100' });
const repos = createRepositories(client, table, DEMO_ORGANIZATION_ID);
const store = new ManagementRepository(client, table, DEMO_ORGANIZATION_ID);
const service = new ManagementService(config, (org) => new ManagementRepository(client, table, org));
const authentication = new AuthService(config, { store: new IdentityRepository(client, table) });
const logger = { info: vi.fn(), error: vi.fn() };
const app = createApp(config, logger, authentication, service);
const tokens: Record<string, string> = {};
const shelters = '/api/v1/shelters', centres = '/api/v1/collection-centres';
const bearer = (identity = 'ngo-admin') => `Bearer ${tokens[identity]}`;
const requestAs = (identity: string) => bearer(identity);
const auditFor = async (id: string) => (await repos.auditLogs.all()).filter((r) => r.targetId === id);
const workRecord = (id: string, shelterId: string): Allocation => {
  const now = new Date().toISOString();
  return { id, organizationId: DEMO_ORGANIZATION_ID, shelterId, collectionCentreId: 'CC-1', inventoryId: 'CC-1_BLANKET',
    resourceType: 'BLANKET', quantity: 5, status: 'RESERVED', version: 1, createdAt: now, updatedAt: now, isDemo: true };
};
function appWithHook(hook: (change: ManagementChange) => Promise<void>) {
  const hooked = new ManagementService(config, (org): ManagementStore => {
    const actual = new ManagementRepository(client, table, org);
    return { repo: actual.repo.bind(actual), fence: actual.fence.bind(actual), commit: async (change) => { await hook(change); await actual.commit(change); } };
  });
  return createApp(config, logger, authentication, hooked);
}
beforeAll(async () => {
  console.info(`Management integration table retained: ${table}`);
  await waitForDatabase(client, 3); await setupTable(client, table); await seedDemoData(client, table); await seedAuthDemoUsers(client, table);
  await seedDemoManagerAssignment(client, { ...local, DYNAMODB_TABLE_NAME: table });
  for (const identityId of ['ngo-admin', 'shelter-manager', 'volunteer', 'donor']) {
    const result = await request(app).post('/api/v1/auth/demo-login').send({ identityId });
    expect(result.status).toBe(200); tokens[identityId] = result.body.data.accessToken as string;
  }
});
afterAll(() => client.destroy());

describe('real DynamoDB Local shelter and collection-centre business APIs', () => {
  it('assigns the synthetic manager idempotently without changing legacy shelter data', async () => {
    const shelter = (await repos.shelters.get('SH-105'))!;
    expect(shelter.assignedManagerId).toBe('USR-MANAGER'); expect(shelter.version).toBe(2);
    const audits = await auditFor(shelter.id);
    expect(audits.map((a) => a.action).sort()).toEqual(['SHELTER_MANAGER_ASSIGNED', 'SHELTER_UPDATED']);
    expect(await seedDemoManagerAssignment(client, { ...local, DYNAMODB_TABLE_NAME: table })).toMatchObject({ assigned: false, version: 2 });
    expect(await repos.shelters.get('SH-105')).toEqual(shelter);
    expect(await auditFor(shelter.id)).toEqual(audits);
  });
  it('creates a complete shelter with an active tenant-local manager and atomic audits', async () => {
    const result = await request(app).post(shelters).set('Authorization', bearer()).send(shelterBody({ assignedManagerId: 'USR-MANAGER' }));
    expect(result.status).toBe(201);
    expect(result.body.data).toMatchObject({ id: 'SH-NEW', version: 1, currentOccupancy: 90, people: 90, assignedManagerId: 'USR-MANAGER', address: '14 Fiction Lane' });
    expect(result.body.data.requirements).toHaveLength(6);
    const saved = (await repos.shelters.get('SH-NEW'))!;
    expect(saved.creationRequestHash).toHaveLength(64); expect(result.body.data.creationRequestHash).toBeUndefined();
    expect((await auditFor('SH-NEW')).map((a) => a.action).sort()).toEqual(['SHELTER_CREATED', 'SHELTER_MANAGER_ASSIGNED']);
    for (const audit of await auditFor('SH-NEW')) expect(audit).toMatchObject({ actorUserId: 'USR-ADMIN', organizationId: DEMO_ORGANIZATION_ID, targetType: 'Shelter', targetId: 'SH-NEW' });
  });
  it('replays identical stable-ID creation and rejects conflicting duplicate requests', async () => {
    const before = await auditFor('SH-NEW');
    expect((await request(app).post(shelters).set('Authorization', bearer()).send(shelterBody({ assignedManagerId: 'USR-MANAGER' }))).status).toBe(200);
    expect((await request(app).post(shelters).set('Authorization', bearer()).send(shelterBody({ name: 'Conflicting Shelter', assignedManagerId: 'USR-MANAGER' }))).status).toBe(409);
    expect(await auditFor('SH-NEW')).toEqual(before);
  });
  it('retrieves a shelter with matching frontend fields and calculated shortages', async () => {
    const response = await request(app).get(`${shelters}/SH-101`).set('Authorization', bearer());
    expect(response.status).toBe(200); expect(response.body.data).toMatchObject(toFrontendShelter((await repos.shelters.get('SH-101'))!));
    const shortage = await request(app).get(`${shelters}/SH-101/shortages`).set('Authorization', bearer());
    expect(shortage.body.data.resources[0]).toMatchObject({ resourceType: 'BLANKET', requiredQuantity: 180, availableQuantity: 0,
      confirmedIncomingQuantity: 80, physicalShortage: 180, netUnmetDemand: 100 });
  });
  it('lets managers view only assigned shelters and update permitted data', async () => {
    const response = await request(app).get(shelters).set('Authorization', bearer('shelter-manager'));
    expect(response.body.data.items.map((s: { id: string }) => s.id).sort()).toEqual(['SH-105', 'SH-NEW']);
    const result = await request(app).patch(`${shelters}/SH-NEW`).set('Authorization', bearer('shelter-manager'))
      .send({ version: 1, currentOccupancy: 120, vulnerablePopulation: 20, address: '15 Fiction Lane' });
    expect(result.status).toBe(200); expect(result.body.data).toMatchObject({ version: 2, overCapacity: true, people: 120, temp: 4, risk: 'High' });
    expect((await request(app).get(`${shelters}/SH-101`).set('Authorization', bearer('shelter-manager'))).status).toBe(404);
    expect((await request(app).patch(`${shelters}/SH-101`).set('Authorization', bearer('shelter-manager')).send({ version: 1, name: 'Unassigned' })).status).toBe(404);
  });
  it.each([{ assignedManagerId: null }, { status: 'INACTIVE' }, { maxCapacity: 200 }, { risk: 'Critical' }])('denies manager-only privilege escalation attempts', async (change) => {
    const before = await repos.shelters.get('SH-NEW');
    expect((await request(app).patch(`${shelters}/SH-NEW`).set('Authorization', bearer('shelter-manager')).send({ version: before!.version, ...change })).status).toBe(403);
    expect(await repos.shelters.get('SH-NEW')).toEqual(before);
  });
  it('updates selected requirements without losing other resources or modifying warehouse stock', async () => {
    const current = (await repos.shelters.get('SH-NEW'))!, inventory = await repos.inventory.all();
    const result = await request(app).patch(`${shelters}/SH-NEW/requirements`).set('Authorization', bearer('shelter-manager'))
      .send({ version: current.version, requirements: [{ resourceType: 'BLANKET', requiredQuantity: 140 }, { resourceType: 'JACKET', availableQuantity: 20 }] });
    expect(result.status).toBe(200); expect(result.body.data).toMatchObject({ needed: 140, received: 30 });
    expect(result.body.data.requirements.find((r: { resourceType: string }) => r.resourceType === 'JACKET')).toMatchObject({ requiredQuantity: 60, availableQuantity: 20, physicalShortage: 40 });
    expect(await repos.inventory.all()).toEqual(inventory);
    expect((await auditFor('SH-NEW')).map((r) => r.action)).toContain('SHELTER_REQUIREMENTS_UPDATED');
  });
  it.each([
    { version: 1, requirements: [{ resourceType: 'BLANKET', requiredQuantity: 1 }, { resourceType: 'BLANKET', availableQuantity: 0 }] },
    { version: 1, requirements: [{ resourceType: 'BLANKET', availableQuantity: -5 }] },
    { version: 1, requirements: [{ resourceType: 'BLANKET', confirmedIncomingQuantity: 1000 }] },
  ])('rejects invalid resource patches before writing', async (body) => {
    const before = await repos.shelters.get('SH-105');
    expect((await request(app).patch(`${shelters}/SH-105/requirements`).set('Authorization', bearer()).send(body)).status).toBe(400);
    expect(await repos.shelters.get('SH-105')).toEqual(before);
  });
  it('validates manager membership/role and does not attach a foreign organization user', async () => {
    const admin = (await repos.users.get('USR-ADMIN'))!, org = (await repos.organizations.get(DEMO_ORGANIZATION_ID))!;
    const other = createRepositories(client, table, 'OTHER-ORG');
    await other.organizations.create({ ...org, id: 'OTHER-ORG', organizationId: 'OTHER-ORG' });
    await other.users.create({ ...admin, id: 'FOREIGN-MANAGER', organizationId: 'OTHER-ORG', role: 'SHELTER_MANAGER' });
    await other.shelters.create({ ...(await repos.shelters.get('SH-101'))!, id: 'SH-FOREIGN', organizationId: 'OTHER-ORG' });
    const current = (await repos.shelters.get('SH-NEW'))!;
    for (const assignedManagerId of ['USR-V1', 'USR-ADMIN', 'FOREIGN-MANAGER', 'MISSING']) {
      expect((await request(app).patch(`${shelters}/SH-NEW`).set('Authorization', bearer()).send({ version: current.version, assignedManagerId })).status).toBe(400);
    }
    expect((await request(app).get(`${shelters}/SH-FOREIGN`).set('Authorization', bearer())).status).toBe(404);
    expect((await request(app).patch(`${shelters}/SH-NEW`).set('Authorization', bearer()).send({ version: current.version, organizationId: 'OTHER-ORG' })).status).toBe(400);
    expect(await repos.shelters.get('SH-NEW')).toEqual(current);
  });
  it('revokes access immediately when an admin clears an assignment', async () => {
    const current = (await repos.shelters.get('SH-NEW'))!;
    const unassigned = await request(app).patch(`${shelters}/SH-NEW`).set('Authorization', bearer()).send({ version: current.version, assignedManagerId: null });
    expect(unassigned.status).toBe(200);
    expect((await request(app).get(`${shelters}/SH-NEW`).set('Authorization', bearer('shelter-manager'))).status).toBe(404);
    const listed = await request(app).get(shelters).set('Authorization', bearer('shelter-manager'));
    expect(listed.body.data.items.map((r: { id: string }) => r.id)).not.toContain('SH-NEW');
    expect((await request(app).patch(`${shelters}/SH-NEW`).set('Authorization', bearer()).send({ version: unassigned.body.data.version, assignedManagerId: 'USR-MANAGER' })).status).toBe(200);
  });
  it('filters search, city, state, status and risk and safely paginates', async () => {
    const found = await request(app).get(shelters).query({ search: 'fictional', city: 'DEMO CITY', state: 'demo state', status: 'ACTIVE', risk: 'High' }).set('Authorization', bearer());
    expect(found.body.data.items.map((r: { id: string }) => r.id)).toEqual(['SH-NEW']);
    let cursor: string | undefined; const ids: string[] = [];
    do {
      const result = await request(app).get(shelters).query({ limit: 1, ...(cursor ? { cursor } : {}) }).set('Authorization', bearer());
      expect(result.status).toBe(200); ids.push(...result.body.data.items.map((r: { id: string }) => r.id));
      cursor = result.body.data.nextCursor ?? undefined;
      expect(ids.length).toBeLessThan(20);
    } while (cursor);
    expect(new Set(ids).size).toBe(ids.length); expect(ids).toHaveLength(6); expect(ids).not.toContain('SH-FOREIGN');
    const empty = await request(app).get(shelters).query({ limit: 1, search: 'No match anywhere' }).set('Authorization', bearer());
    expect(empty.body.data.items).toEqual([]); expect(empty.body.data.nextCursor).toBeTruthy();
    expect((await request(app).get(shelters).query({ limit: 101 }).set('Authorization', bearer())).status).toBe(400);
    expect((await request(app).get(shelters).query({ cursor: 'forged' }).set('Authorization', bearer())).status).toBe(400);
    expect((await request(app).get(shelters).query({ limit: 1, search: 'Changed scope', cursor: empty.body.data.nextCursor }).set('Authorization', bearer())).status).toBe(400);
  });
  it('returns 409 for stale updates without changing the record or audit history', async () => {
    const current = await repos.shelters.get('SH-NEW'), history = await auditFor('SH-NEW');
    const response = await request(app).patch(`${shelters}/SH-NEW`).set('Authorization', bearer()).send({ version: 1, name: 'Lost update' });
    expect(response.status).toBe(409); expect(response.body.error.code).toBe('STALE_VERSION');
    expect(await repos.shelters.get('SH-NEW')).toEqual(current); expect(await auditFor('SH-NEW')).toEqual(history);
  });
  it('commits exactly one of two concurrent updates and only its audit', async () => {
    const current = (await repos.shelters.get('SH-NEW'))!, history = await auditFor('SH-NEW');
    const results = await Promise.all(['Concurrent A', 'Concurrent B'].map((name) => request(app).patch(`${shelters}/SH-NEW`).set('Authorization', bearer()).send({ version: current.version, name })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await repos.shelters.get('SH-NEW'))?.version).toBe(current.version + 1);
    expect(await auditFor('SH-NEW')).toHaveLength(history.length + 1);
  });
  it('creates, retrieves, searches and updates collection centres idempotently', async () => {
    const created = await request(app).post(centres).set('Authorization', bearer()).send(centreBody());
    expect(created.status).toBe(201); expect(created.body.data.inventorySummary.availableQuantity).toBe(0);
    expect((await request(app).post(centres).set('Authorization', bearer()).send(centreBody())).status).toBe(200);
    const changed = await request(app).patch(`${centres}/CC-NEW`).set('Authorization', bearer()).send({ version: 1, name: 'Updated Fictional Centre' });
    expect(changed.status).toBe(200); expect(changed.body.data.version).toBe(2);
    expect((await request(app).get(`${centres}/CC-NEW`).set('Authorization', bearer())).body.data.name).toBe('Updated Fictional Centre');
    const found = await request(app).get(centres).query({ search: 'updated', city: 'Demo City', state: 'Demo State', status: 'ACTIVE' }).set('Authorization', bearer());
    expect(found.body.data.items.map((r: { id: string }) => r.id)).toEqual(['CC-NEW']);
    expect((await request(app).get(centres).query({ risk: 'High' }).set('Authorization', bearer())).status).toBe(400);
    expect((await request(app).patch(`${centres}/CC-NEW`).set('Authorization', bearer()).send({ version: 1, name: 'Stale centre' })).status).toBe(409);
  });
  it('reads accurate inventory summaries repeatedly with zero inventory mutations', async () => {
    const before = await repos.inventory.all();
    for (let pass = 0; pass < 2; pass++) {
      const response = await request(app).get(`${centres}/CC-1/inventory`).set('Authorization', bearer());
      expect(response.status).toBe(200); expect(response.body.data.resources).toHaveLength(6);
      expect(response.body.data.totals).toEqual({ availableQuantity: 570, reservedQuantity: 80, inTransitQuantity: 0, receivedQuantity: 680, distributedQuantity: 30 });
      await request(app).get(`${centres}/CC-1`).set('Authorization', bearer()); await request(app).get(centres).set('Authorization', bearer());
    }
    expect(await repos.inventory.all()).toEqual(before);
    expect((await request(app).patch(`${centres}/CC-1/inventory`).set('Authorization', bearer()).send({ availableQuantity: 999 })).status).toBe(404);
    expect((await request(app).patch(`${centres}/CC-1`).set('Authorization', bearer()).send({ version: 1, availableQuantity: 999 })).status).toBe(400);
    expect(await repos.inventory.all()).toEqual(before);
  });
  it.each(['volunteer', 'donor'])('denies every management endpoint to %s', async (identity) => {
    for (const [method, path] of [['get', shelters], ['get', `${shelters}/SH-101`], ['post', shelters], ['patch', `${shelters}/SH-101`],
      ['patch', `${shelters}/SH-101/requirements`], ['get', `${shelters}/SH-101/shortages`], ['get', centres], ['get', `${centres}/CC-1`],
      ['post', centres], ['patch', `${centres}/CC-1`], ['get', `${centres}/CC-1/inventory`]] as const) {
      expect((await request(app)[method](path).set('Authorization', requestAs(identity)).send({ version: 1 })).status).toBe(403);
    }
  });
  it('denies centre management and shelter creation to managers', async () => {
    for (const path of [centres, `${centres}/CC-1`, `${centres}/CC-1/inventory`]) expect((await request(app).get(path).set('Authorization', bearer('shelter-manager'))).status).toBe(403);
    expect((await request(app).post(shelters).set('Authorization', bearer('shelter-manager')).send(shelterBody())).status).toBe(403);
  });
  it('safely deactivates/reactivates clear facilities with all required audit actions', async () => {
    const shelter = (await repos.shelters.get('SH-NEW'))!;
    const disabled = await request(app).patch(`${shelters}/SH-NEW`).set('Authorization', bearer()).send({ version: shelter.version, status: 'INACTIVE' });
    expect(disabled.status).toBe(200);
    expect((await request(app).patch(`${shelters}/SH-NEW`).set('Authorization', bearer('shelter-manager')).send({ version: disabled.body.data.version, name: 'Disallowed closed update' })).status).toBe(409);
    expect((await request(app).patch(`${shelters}/SH-NEW`).set('Authorization', bearer()).send({ version: disabled.body.data.version, status: 'ACTIVE' })).status).toBe(200);
    const centre = (await repos.collectionCentres.get('CC-NEW'))!;
    expect((await request(app).patch(`${centres}/CC-NEW`).set('Authorization', bearer()).send({ version: centre.version, status: 'INACTIVE' })).status).toBe(200);
    const actions = (await repos.auditLogs.all()).map((r) => r.action);
    for (const action of ['SHELTER_CREATED', 'SHELTER_UPDATED', 'SHELTER_REQUIREMENTS_UPDATED', 'SHELTER_MANAGER_ASSIGNED', 'SHELTER_DEACTIVATED',
      'COLLECTION_CENTRE_CREATED', 'COLLECTION_CENTRE_UPDATED', 'COLLECTION_CENTRE_DEACTIVATED']) expect(actions).toContain(action);
  });
  it('blocks unresolved work and preserves historical allocation/delivery records on deactivation', async () => {
    const allocations = await repos.allocations.all(), deliveries = await repos.deliveries.all();
    expect((await request(app).patch(`${shelters}/SH-101`).set('Authorization', bearer()).send({ version: 1, status: 'INACTIVE' })).status).toBe(409);
    expect((await request(app).patch(`${centres}/CC-1`).set('Authorization', bearer()).send({ version: 1, status: 'INACTIVE' })).status).toBe(409);
    expect((await request(app).patch(`${shelters}/SH-103`).set('Authorization', bearer()).send({ version: 1, status: 'INACTIVE' })).status).toBe(200);
    expect(await repos.allocations.all()).toEqual(allocations); expect(await repos.deliveries.all()).toEqual(deliveries);
  });
  it('rolls back a business update if its audit write conflicts', async () => {
    const current = (await repos.collectionCentres.get('CC-NEW'))!, originalAudit = (await repos.auditLogs.get('AUDIT-DEMO-001'))!;
    const entity = parseEntity('CollectionCentre', { ...current, name: 'Must roll back', version: current.version + 1, updatedAt: new Date().toISOString() });
    await expect(store.commit({ type: 'CollectionCentre', entity, actor: await authentication.authenticate(tokens['ngo-admin']!), expectedVersion: current.version,
      audits: [{ ...originalAudit, action: 'COLLECTION_CENTRE_UPDATED', targetId: current.id, targetType: 'CollectionCentre' }] })).rejects.toMatchObject({ statusCode: 409 });
    expect(await repos.collectionCentres.get(current.id)).toEqual(current);
    expect(await repos.auditLogs.get(originalAudit.id)).toEqual(originalAudit);
  });
  it('rejects an assignment when the manager becomes inactive after validation', async () => {
    const original = (await repos.users.get('USR-MANAGER'))!;
    await repos.users.create({ ...original, id: 'USR-RACE-MANAGER' });
    let raced = false;
    const hookedApp = appWithHook(async (change) => {
      if (!raced && change.manager?.id === 'USR-RACE-MANAGER') {
        raced = true; const manager = (await repos.users.get('USR-RACE-MANAGER'))!;
        await repos.users.replace({ ...manager, status: 'INACTIVE' }, manager.version);
      }
    });
    const current = (await repos.shelters.get('SH-NEW'))!, audits = await auditFor('SH-NEW');
    expect((await request(hookedApp).patch(`${shelters}/SH-NEW`).set('Authorization', bearer()).send({ version: current.version, assignedManagerId: 'USR-RACE-MANAGER' })).status).toBe(409);
    expect(await repos.shelters.get('SH-NEW')).toEqual(current); expect(await auditFor('SH-NEW')).toEqual(audits);
  });
  it('rejects a manager write if an admin concurrently removes ownership', async () => {
    let raced = false; const actor = await authentication.authenticate(tokens['ngo-admin']!);
    const hookedApp = appWithHook(async (change) => {
      if (!raced && change.actor.role === 'SHELTER_MANAGER') {
        raced = true; const current = (await repos.shelters.get(change.entity.id))!;
        await service.patchShelter(actor, current.id, { version: current.version, assignedManagerId: null });
      }
    });
    const current = (await repos.shelters.get('SH-NEW'))!;
    expect((await request(hookedApp).patch(`${shelters}/SH-NEW`).set('Authorization', bearer('shelter-manager')).send({ version: current.version, name: 'Unauthorized race winner' })).status).toBe(409);
    expect((await repos.shelters.get('SH-NEW'))).toMatchObject({ name: current.name, assignedManagerId: null });
  });
  it('fences deactivation against a new allocation inserted after the active-work query', async () => {
    expect((await request(app).post(shelters).set('Authorization', bearer()).send(shelterBody({ id: 'SH-PHANTOM' }))).status).toBe(201);
    let raced = false;
    const hookedApp = appWithHook(async (change) => {
      if (!raced && change.entity.id === 'SH-PHANTOM' && change.entity.status === 'INACTIVE') {
        raced = true; const stock = (await repos.inventory.get('CC-1_BLANKET'))!;
        await repos.inventory.reserve(workRecord('AL-PHANTOM', 'SH-PHANTOM'), stock.version);
      }
    });
    const before = await auditFor('SH-PHANTOM');
    expect((await request(hookedApp).patch(`${shelters}/SH-PHANTOM`).set('Authorization', bearer()).send({ version: 1, status: 'INACTIVE' })).status).toBe(409);
    expect((await repos.shelters.get('SH-PHANTOM'))?.status).toBe('ACTIVE');
    expect(await repos.allocations.get('AL-PHANTOM')).toBeTruthy(); expect(await auditFor('SH-PHANTOM')).toEqual(before);
  });
  it('prevents low-level new active work against an inactive facility without touching stock', async () => {
    const stock = (await repos.inventory.get('CC-1_BLANKET'))!;
    await expect(repos.inventory.reserve(workRecord('AL-INACTIVE', 'SH-103'), stock.version)).rejects.toThrow();
    await expect(repos.allocations.create(workRecord('AL-CRUD-INACTIVE', 'SH-103'))).rejects.toThrow();
    const delivery = (await repos.deliveries.get('DL-1'))!;
    await expect(repos.deliveries.create({ ...delivery, id: 'DL-INACTIVE', shelterId: 'SH-103' })).rejects.toThrow();
    expect(await repos.inventory.get(stock.id)).toEqual(stock);
    expect(await repos.allocations.get('AL-INACTIVE')).toBeUndefined();
  });
  it('protects collection centre deactivation from concurrent work too', async () => {
    expect((await request(app).post(centres).set('Authorization', bearer()).send(centreBody({ id: 'CC-PHANTOM' }))).status).toBe(201);
    const source = workRecord('AL-CENTRE-PHANTOM', 'SH-105');
    let raced = false;
    const hookedApp = appWithHook(async (change) => {
      if (!raced && change.entity.id === 'CC-PHANTOM' && change.entity.status === 'INACTIVE') {
        raced = true;
        await repos.allocations.create({ ...source, collectionCentreId: 'CC-PHANTOM', inventoryId: 'CC-PHANTOM_BLANKET' });
      }
    });
    expect((await request(hookedApp).patch(`${centres}/CC-PHANTOM`).set('Authorization', bearer()).send({ version: 1, status: 'INACTIVE' })).status).toBe(409);
    expect((await repos.collectionCentres.get('CC-PHANTOM'))?.status).toBe('ACTIVE');
  });
  it('keeps all endpoints authenticated, returns safe errors and exposes no workflow write endpoints', async () => {
    expect((await request(app).get(shelters)).status).toBe(401);
    expect((await request(app).get(centres)).status).toBe(401);
    const invalid = await request(app).get(`${shelters}/invalid%23id`).set('Authorization', bearer());
    expect(invalid.status).toBe(400); expect(JSON.stringify(invalid.body)).not.toContain('DynamoDB');
    // Phase 06 registers allocations; incomplete proposals fail validation.
    expect((await request(app).post('/api/v1/allocations').set('Authorization', bearer()).send({})).status).toBe(400);
    // Phase 05 registers donations; an incomplete request must now fail validation.
    expect((await request(app).post('/api/v1/donations').set('Authorization', bearer()).send({})).status).toBe(400);
    expect((await request(app).get('/api/v1/health')).status).toBe(200);
  });
});
