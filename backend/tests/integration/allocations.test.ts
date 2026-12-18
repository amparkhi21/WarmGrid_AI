import { randomUUID } from 'node:crypto';
import request, { type Response } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app';
import { AuthService } from '../../src/auth/service';
import { createDynamoDBDocumentClient } from '../../src/config/dynamodb';
import { localConfiguration, waitForDatabase } from '../../src/database/local';
import { setupTable } from '../../src/database/table';
import { seedDemoData } from '../../src/database/seed';
import { seedAuthDemoUsers } from '../../src/database/auth-demo';
import { seedDemoManagerAssignment } from '../../src/database/management-demo';
import { DEMO_ORGANIZATION_ID as org } from '../../src/database/demo-data';
import { createRepositories } from '../../src/repositories';
import { AllocationRepository, AllocationTransactionConflict, type AllocationChange, type AllocationStore } from '../../src/repositories/allocation-repository';
import { DonationRepository } from '../../src/repositories/donation-repository';
import { IdentityRepository } from '../../src/repositories/identity-repository';
import { AllocationService } from '../../src/services/allocation-service';
import { inventoryId, type Allocation, type ResourceType } from '../../src/models/entities';
import { demoConfig } from '../helpers/auth';

const local = localConfiguration({ ...process.env, NODE_ENV: 'test', DYNAMODB_ENDPOINT: process.env.DYNAMODB_TEST_ENDPOINT ?? 'http://127.0.0.1:8001' });
const client = createDynamoDBDocumentClient(local), table = `warmgrid-test-allocations-${randomUUID()}`;
const config = demoConfig({ DYNAMODB_ENDPOINT: local.DYNAMODB_ENDPOINT!, DYNAMODB_TABLE_NAME: table, AUTH_RATE_LIMIT_PER_MINUTE: '6000', DEMO_LOGIN_RATE_LIMIT_PER_MINUTE: '100' });
const repos = createRepositories(client, table, org), store = new AllocationRepository(client, table, org), movementStore = new DonationRepository(client, table, org);
const auth = new AuthService(config, { store: new IdentityRepository(client, table) });
const service = new AllocationService(config, (tenant) => new AllocationRepository(client, table, tenant));
const app = createApp(config, undefined, auth, undefined, undefined, service);
const path = '/api/v1/allocations', tokens: Record<string, string> = {};
const bearer = (role = 'ngo-admin') => `Bearer ${tokens[role]}`;
const post = (url: string, body: object, key?: string, role = 'ngo-admin') => {
  const q = request(app).post(url).set('Authorization', bearer(role)); return (key ? q.set('Idempotency-Key', key) : q).send(body);
};
const get = (url: string, role = 'ngo-admin') => request(app).get(url).set('Authorization', bearer(role));
async function fixtures(countCentres = 1, countShelters = 1, available = 100, demand = 100) {
  const shelters = [], centres = [], now = new Date().toISOString();
  const baseShelter = (await repos.shelters.get('SH-105'))!, baseCentre = (await repos.collectionCentres.get('CC-1'))!;
  for (let i = 0; i < countShelters; i++) {
    const id = `SH-${randomUUID()}`;
    const shelter = await repos.shelters.create({ ...baseShelter, id, status: 'ACTIVE', version: 1, requirementVersion: 1,
      needed: demand, received: 0, requirements: [{ resourceType: 'BLANKET', requiredQuantity: demand, availableQuantity: 0 }],
      assignedManagerId: 'USR-MANAGER', createdAt: now, updatedAt: now }); shelters.push(shelter);
  }
  for (let i = 0; i < countCentres; i++) {
    const id = `CC-${randomUUID()}`, centre = await repos.collectionCentres.create({ ...baseCentre, id, status: 'ACTIVE', version: 1, createdAt: now, updatedAt: now });
    await repos.inventory.create({ id: inventoryId(id, 'BLANKET'), organizationId: org, collectionCentreId: id, resourceType: 'BLANKET', status: 'ACTIVE',
      receivedQuantity: available, availableQuantity: available, reservedQuantity: 0, inTransitQuantity: 0, distributedQuantity: 0,
      createdAt: now, updatedAt: now, version: 1, isDemo: true }); centres.push(centre);
  }
  return { shelters, centres, shelter: shelters[0]!, centre: centres[0]!, stockId: inventoryId(centres[0]!.id, 'BLANKET') };
}
async function propose(shelterId: string, collectionCentreId: string, quantity = 50, key?: string) {
  const response = await post(path, { shelterId, collectionCentreId, resourceType: 'BLANKET', quantity }, key);
  expect(response.status).toBe(201); return response.body.data as { id: string; version: number; requirementVersion: number };
}
const approve = (id: string, key?: string, fields: object = {}) => post(`${path}/${id}/approve`, { version: 1, requirementVersion: 1, ...fields }, key);
const cancel = (id: string, version = 2, key?: string) => post(`${path}/${id}/cancel`, { version, reason: 'NGO reviewed release' }, key);
const deliveries = async (id: string) => (await repos.deliveries.all()).filter((d) => d.allocationId === id);
async function movements(id: string) {
  const all = []; let cursor: string | undefined;
  do { const p = await movementStore.movements(100, cursor); all.push(...p.items); cursor = p.cursor; } while (cursor);
  return all.filter((m) => m.allocationId === id);
}
async function changeDemand(shelterId: string, requiredQuantity: number, availableQuantity = 0, role = 'ngo-admin') {
  const s = (await repos.shelters.get(shelterId))!;
  return request(app).patch(`/api/v1/shelters/${shelterId}/requirements`).set('Authorization', bearer(role))
    .send({ version: s.version, requirements: [{ resourceType: 'BLANKET', requiredQuantity, availableQuantity }] });
}
function hooked(hook: (change: AllocationChange) => Promise<void>) {
  return new AllocationService(config, (tenant): AllocationStore => {
    const actual = new AllocationRepository(client, table, tenant);
    return { repo: actual.repo.bind(actual), replay: actual.replay.bind(actual), work: actual.work.bind(actual),
      commit: async (change) => { await hook(change); await actual.commit(change); } };
  });
}
beforeAll(async () => {
  console.info(`Allocation integration table retained: ${table}`);
  await waitForDatabase(client, 3); await setupTable(client, table); await seedDemoData(client, table); await seedAuthDemoUsers(client, table);
  await seedDemoManagerAssignment(client, { ...local, DYNAMODB_TABLE_NAME: table });
  for (const identityId of ['ngo-admin', 'donor', 'shelter-manager', 'volunteer']) {
    const response = await request(app).post('/api/v1/auth/demo-login').send({ identityId });
    expect(response.status).toBe(200); tokens[identityId] = response.body.data.accessToken as string;
  }
});

describe('Phase 06 real database workflows, retries and authorization', () => {
  it('persists exact results for concurrent keyed creation, approval and cancellation through a fresh service', async () => {
    const f = await fixtures(), body = { shelterId: f.shelter.id, collectionCentreId: f.centre.id, resourceType: 'BLANKET', quantity: 50 }, key = randomUUID();
    const created = await Promise.all(Array.from({ length: 8 }, () => post(path, body, key)));
    expect(created.map((r) => r.status)).toEqual(Array(8).fill(201));
    expect(new Set(created.map((r) => r.body.data.id)).size).toBe(1); const id = created[0]!.body.data.id;
    const approvals = await Promise.all(Array.from({ length: 20 }, () => approve(id, 'same-approve')));
    expect(approvals.map((r) => r.status)).toEqual(Array(20).fill(200));
    for (const r of approvals) expect(r.body).toEqual(approvals[0]!.body);
    expect(await deliveries(id)).toHaveLength(1); expect(await movements(id)).toHaveLength(1);
    expect((await post(path, { ...body, quantity: 51 }, key)).body.error.code).toBe('IDEMPOTENCY_MISMATCH');
    const cancellations = await Promise.all(Array.from({ length: 20 }, () => cancel(id, 2, 'same-cancel')));
    expect(cancellations.map((r) => r.status)).toEqual(Array(20).fill(200));
    for (const r of cancellations) expect(r.body).toEqual(cancellations[0]!.body);
    const fresh = new AllocationService(config, (tenant) => new AllocationRepository(client, table, tenant));
    const replay = await fresh.approve(await auth.authenticate(tokens['ngo-admin']!), id, { version: 1, requirementVersion: 1, acknowledgeRequirementChange: false }, 'same-approve', 'fresh-process');
    expect(replay.record).toEqual(approvals[0]!.body.data);
    expect((await post(path, body, key)).body).toEqual(created[0]!.body);
    expect(await repos.inventory.get(f.stockId)).toMatchObject({ availableQuantity: 100, reservedQuantity: 0, receivedQuantity: 100 });
    expect((await movements(id)).map((m) => m.movementType).sort()).toEqual(['RESERVATION_RELEASED', 'STOCK_RESERVED']);
  });
  it('does not double-count legacy RESERVED commitments and their pending delivery', async () => {
    const before = (await get('/api/v1/shelters/SH-101/shortages')).body.data.resources[0];
    expect(before).toMatchObject({ requiredQuantity: 180, confirmedIncomingQuantity: 80, netUnmetDemand: 100 });
    const a = await propose('SH-101', 'CC-1', 101);
    expect((await approve(a.id, undefined, { requirementVersion: (await repos.shelters.get('SH-101'))!.version })).body.error.code).toBe('INSUFFICIENT_DEMAND');
    expect((await get(`${path}/AL-1`)).body.data).toMatchObject({ status: 'APPROVED', legacyStatus: 'RESERVED', approvedAt: null });
  });
  it('releases eligible legacy reservations while preserving their original delivery IDs', async () => {
    const f = await fixtures(), now = new Date().toISOString();
    const a: Allocation = { id: `LEGACY-${randomUUID()}`, organizationId: org, shelterId: f.shelter.id, collectionCentreId: f.centre.id,
      inventoryId: f.stockId, resourceType: 'BLANKET', quantity: 20, status: 'RESERVED', version: 1, isDemo: true, createdAt: now, updatedAt: now };
    await repos.inventory.reserve(a, 1);
    const deliveryId = `OLD-${randomUUID()}`;
    await repos.deliveries.create({ id: deliveryId, organizationId: org, allocationId: a.id, shelterId: f.shelter.id, collectionCentreId: f.centre.id,
      resourceType: 'BLANKET', quantity: 20, status: 'Pending', version: 1, isDemo: true, createdAt: now, updatedAt: now });
    const result = await cancel(a.id, 1);
    expect(result.status).toBe(200); expect(result.body.data.deliveryId).toBe(deliveryId);
    expect((await repos.deliveries.get(deliveryId))!.status).toBe('CANCELLED');
    expect(await repos.inventory.get(f.stockId)).toMatchObject({ availableQuantity: 100, reservedQuantity: 0, receivedQuantity: 100 });
  });
  it('invalidates stale proposals and requires explicit review of current revision before approval', async () => {
    const f = await fixtures(), a = await propose(f.shelter.id, f.centre.id, 30);
    expect((await changeDemand(f.shelter.id, 40, 0, 'shelter-manager')).status).toBe(200);
    expect((await approve(a.id)).body.error.code).toBe('STALE_REQUIREMENT_VERSION');
    expect((await approve(a.id, undefined, { requirementVersion: 2 })).body.error.code).toBe('ALLOCATION_REVIEW_REQUIRED');
    expect((await get(`${path}/${a.id}/validate`)).body.data).toMatchObject({ requirementVersion: 2, eligibleForApproval: false });
    expect((await approve(a.id, undefined, { requirementVersion: 2, acknowledgeRequirementChange: true })).status).toBe(200);
  });
  it('distributes combined excess across multiple allocations once, including changes to shelter availability', async () => {
    const f = await fixtures(), a = await propose(f.shelter.id, f.centre.id, 50), b = await propose(f.shelter.id, f.centre.id, 30);
    await approve(a.id); await approve(b.id); const before = await repos.inventory.get(f.stockId);
    expect((await changeDemand(f.shelter.id, 100, 60)).status).toBe(200);
    const result = await get(`${path}/review-required?shelterId=${f.shelter.id}&limit=100`);
    expect(result.body.data.items).toHaveLength(2);
    expect(result.body.data.items.reduce((n: number, row: { suggestedReleaseQuantity: number }) => n + row.suggestedReleaseQuantity, 0)).toBe(40);
    expect(await repos.inventory.get(f.stockId)).toEqual(before);
    const again = await get(`${path}/review-required?shelterId=${f.shelter.id}&limit=100`);
    expect(again.body.data).toEqual(result.body.data);
  });
  it('detects a legacy low-level writer between demand read and approval commit', async () => {
    const f = await fixtures(2), a = await propose(f.shelter.id, f.centres[0]!.id, 70), now = new Date().toISOString();
    let changed = false;
    const racing = hooked(async () => {
      if (changed) return; changed = true;
      await repos.inventory.reserve({ id: `LEGACY-${randomUUID()}`, organizationId: org, shelterId: f.shelter.id, collectionCentreId: f.centres[1]!.id,
        inventoryId: inventoryId(f.centres[1]!.id, 'BLANKET'), resourceType: 'BLANKET', quantity: 70, status: 'RESERVED',
        version: 1, createdAt: now, updatedAt: now, isDemo: true }, 1);
    });
    await expect(racing.approve(await auth.authenticate(tokens['ngo-admin']!), a.id, { version: 1, requirementVersion: 1, acknowledgeRequirementChange: false }, undefined, 'legacy-race'))
      .rejects.toMatchObject({ code: 'INSUFFICIENT_DEMAND' });
    expect((await repos.allocations.get(a.id))!.status).toBe('PROPOSED');
    expect((await repos.inventory.get(f.stockId))!.reservedQuantity).toBe(0);
  });
  it('prevents a delivery-assignment race from releasing reserved stock', async () => {
    const f = await fixtures(), a = await propose(f.shelter.id, f.centre.id); await approve(a.id);
    const before = await repos.inventory.get(f.stockId); let changed = false;
    const racing = hooked(async () => {
      if (changed) return; changed = true;
      const d = (await deliveries(a.id))[0]!;
      await repos.deliveries.replace({ ...d, volunteerId: 'VOL-1', status: 'CLAIMED' }, d.version);
    });
    await expect(racing.decide(await auth.authenticate(tokens['ngo-admin']!), a.id, 'cancel', { version: 2, reason: 'Assignment race' }, undefined, 'assignment-race')).rejects.toMatchObject({ code: 'DELIVERY_ALREADY_CLAIMED' });
    expect(await repos.inventory.get(f.stockId)).toEqual(before); expect((await repos.allocations.get(a.id))!.status).toBe('APPROVED');
    expect((await movements(a.id)).filter((m) => m.movementType === 'RESERVATION_RELEASED')).toHaveLength(0);
  });
  it('checks active centre and shelter state again in the approval transaction', async () => {
    for (const type of ['Shelter', 'CollectionCentre'] as const) {
      const f = await fixtures(), a = await propose(f.shelter.id, f.centre.id); let changed = false;
      const racing = hooked(async () => {
        if (changed) return; changed = true;
        if (type === 'Shelter') await repos.shelters.replace({ ...f.shelter, status: 'INACTIVE' }, 1);
        else await repos.collectionCentres.replace({ ...f.centre, status: 'INACTIVE' }, 1);
      });
      await expect(racing.approve(await auth.authenticate(tokens['ngo-admin']!), a.id,
        { version: 1, requirementVersion: 1, acknowledgeRequirementChange: false }, undefined, 'parent-race')).rejects.toMatchObject({ code: type === 'Shelter' ? 'INACTIVE_SHELTER' : 'INACTIVE_CENTRE' });
      expect((await repos.inventory.get(f.stockId))!.reservedQuantity).toBe(0); expect(await deliveries(a.id)).toHaveLength(0);
    }
  });
  it('keeps new approved work visible to facility deactivation checks', async () => {
    const f = await fixtures(), a = await propose(f.shelter.id, f.centre.id); await approve(a.id);
    for (const [endpoint, id] of [['shelters', f.shelter.id], ['collection-centres', f.centre.id]]) {
      const result = await request(app).patch(`/api/v1/${endpoint}/${id}`).set('Authorization', bearer()).send({ version: 1, status: 'INACTIVE' });
      expect(result.status).toBe(409); expect(result.body.error.code).toBe('ACTIVE_WORK_EXISTS');
    }
    expect((await cancel(a.id)).status).toBe(200);
    expect((await request(app).patch(`/api/v1/collection-centres/${f.centre.id}`).set('Authorization', bearer()).send({ version: 1, status: 'INACTIVE' })).status).toBe(200);
  });
  it('records atomic movement and audit events with actor and correlation, and exposes allocation movement filters', async () => {
    const f = await fixtures(), a = await propose(f.shelter.id, f.centre.id);
    const response = await request(app).post(`${path}/${a.id}/approve`).set('Authorization', bearer()).set('X-Request-ID', 'allocation-audit')
      .send({ version: 1, requirementVersion: 1 }); expect(response.status).toBe(200);
    const audits = (await repos.auditLogs.all()).filter((row) => row.correlationId === 'allocation-audit');
    expect(audits.map((row) => row.action).sort()).toEqual(['ALLOCATION_APPROVED', 'DELIVERY_CREATED', 'STOCK_RESERVED']);
    expect(audits.every((row) => row.actorUserId === 'USR-ADMIN' && row.organizationId === org)).toBe(true);
    const result = await get(`/api/v1/inventory/transactions?allocationId=${a.id}&movementType=STOCK_RESERVED&limit=100`);
    expect(result.body.data.items).toHaveLength(1); expect(result.body.data.items[0]).toMatchObject({ allocationId: a.id, actorId: 'USR-ADMIN', correlationId: 'allocation-audit' });
    expect((await cancel(a.id)).status).toBe(200);
    expect((await repos.auditLogs.all()).filter((row) => row.targetId === `DL-${a.id}`).map((row) => row.action).sort()).toEqual(['DELIVERY_CANCELLED', 'DELIVERY_CREATED']);
  });
  it('rejects and cancels proposals without inventory, delivery or movement effects', async () => {
    const f = await fixtures(), before = await repos.inventory.get(f.stockId);
    for (const action of ['reject', 'cancel']) {
      const a = await propose(f.shelter.id, f.centre.id), response = await post(`${path}/${a.id}/${action}`, { version: 1, reason: 'Reviewed' }, `${action}-key`);
      expect(response.status).toBe(200); expect((await approve(a.id)).status).toBe(409);
      expect(await deliveries(a.id)).toHaveLength(0); expect(await movements(a.id)).toHaveLength(0);
    }
    expect(await repos.inventory.get(f.stockId)).toEqual(before);
  });
  it.each(['donor', 'volunteer'])('denies allocation reads and writes to %s', async (role) => {
    expect((await get(path, role)).status).toBe(403);
    expect((await post(`${path}/AL-1/approve`, { version: 1, requirementVersion: 1 }, undefined, role)).status).toBe(403);
  });
  it('limits managers to assigned shelters and immediately revokes cleared assignments', async () => {
    const f = await fixtures(), a = await propose(f.shelter.id, f.centre.id);
    expect((await get(`${path}/${a.id}`, 'shelter-manager')).status).toBe(200);
    expect((await get(`${path}/AL-1`, 'shelter-manager')).status).toBe(404);
    const validation = await get(`${path}/${a.id}/validate`, 'shelter-manager'); expect(validation.body.data.availableInventoryQuantity).toBeNull();
    expect((await post(`${path}/${a.id}/approve`, { version: 1, requirementVersion: 1 }, undefined, 'shelter-manager')).status).toBe(403);
    const cleared = await request(app).patch(`/api/v1/shelters/${f.shelter.id}`).set('Authorization', bearer()).send({ version: 1, assignedManagerId: null }); expect(cleared.status).toBe(200);
    expect((await get(`${path}/${a.id}`, 'shelter-manager')).status).toBe(404);
  });
  it('prevents tenant/reference/metadata bypass and cross-scope cursors', async () => {
    const foreign = createRepositories(client, table, 'FOREIGN-ALLOCATION-ORG'), f = await fixtures(), original = (await repos.allocations.get('AL-1'))!;
    await foreign.allocations.create({ ...original, id: 'FOREIGN-ALLOCATION', organizationId: 'FOREIGN-ALLOCATION-ORG' });
    await foreign.shelters.create({ ...f.shelter, id: 'FOREIGN-SHELTER', organizationId: 'FOREIGN-ALLOCATION-ORG' });
    expect((await get(`${path}/FOREIGN-ALLOCATION`)).status).toBe(404);
    expect((await post(path, { shelterId: 'FOREIGN-SHELTER', collectionCentreId: f.centre.id, resourceType: 'BLANKET', quantity: 5 })).status).toBe(404);
    expect((await post(path, { shelterId: f.shelter.id, collectionCentreId: f.centre.id, resourceType: 'BLANKET', quantity: 5, recommendationSource: 'AI' })).status).toBe(400);
    const first = await get(`${path}?limit=1`), cursor = first.body.data.nextCursor;
    expect(cursor).toBeTypeOf('string');
    expect((await get(`${path}?limit=2&cursor=${encodeURIComponent(cursor)}`)).status).toBe(400);
    expect((await get(`${path}/review-required?limit=1&cursor=${encodeURIComponent(cursor)}`)).status).toBe(400);
  });
  it('paginates and filters primary tenant allocation queries without duplicates', async () => {
    const f = await fixtures(), a = await propose(f.shelter.id, f.centre.id), b = await propose(f.shelter.id, f.centre.id);
    let cursor: string | null = null; const ids: string[] = [];
    do {
      const response: Response = await request(app).get(path).query({ limit: 3, shelterId: f.shelter.id, ...(cursor ? { cursor } : {}) }).set('Authorization', bearer());
      expect(response.status).toBe(200); ids.push(...response.body.data.items.map((row: { id: string }) => row.id)); cursor = response.body.data.nextCursor;
    } while (cursor);
    expect(ids.sort()).toEqual([a.id, b.id].sort());
    expect(new Set(ids).size).toBe(2);
  });
  it('preserves inventory conservation and historical received/distributed quantities across all scenarios', async () => {
    for (const stock of await repos.inventory.all()) {
      expect(stock.receivedQuantity).toBe(stock.availableQuantity + stock.reservedQuantity + stock.inTransitQuantity + stock.distributedQuantity);
      expect(stock.availableQuantity).toBeGreaterThanOrEqual(0); expect(stock.reservedQuantity).toBeGreaterThanOrEqual(0);
    }
  });
  it('rejects frozen stock and invalid approval/cancellation metadata without partial effects', async () => {
    const f = await fixtures(), a = await propose(f.shelter.id, f.centre.id), stock = (await repos.inventory.get(f.stockId))!;
    await repos.inventory.replace({ ...stock, status: 'FROZEN' }, stock.version);
    expect((await approve(a.id)).body.error.code).toBe('INVENTORY_FROZEN');
    expect((await approve(a.id, undefined, { approvedBy: 'USR-DONOR' })).status).toBe(400);
    expect((await post(`${path}/${a.id}/cancel`, { version: 1, reason: 'Test', organizationId: 'OTHER' })).status).toBe(400);
    expect(await deliveries(a.id)).toHaveLength(0); expect(await movements(a.id)).toHaveLength(0);
  });
  it('includes unclaimed commitment changes in the demand guard and blocks inconsistent active work', async () => {
    const f = await fixtures(), a = await propose(f.shelter.id, f.centre.id), now = new Date().toISOString();
    await repos.deliveries.create({ id: `ORPHAN-${randomUUID()}`, organizationId: org, allocationId: 'MISSING-ALLOCATION', shelterId: f.shelter.id,
      collectionCentreId: f.centre.id, resourceType: 'BLANKET', quantity: 10, status: 'PENDING', version: 1, isDemo: true, createdAt: now, updatedAt: now });
    expect((await approve(a.id)).body.error.code).toBe('ALLOCATION_REVIEW_REQUIRED');
    expect((await repos.inventory.get(f.stockId))!.reservedQuantity).toBe(0);
    expect((await get(`${path}/${a.id}`)).body.data.review.reasons).toContain('COMMITMENT_INCONSISTENT');
  });
});
afterAll(() => client.destroy());

describe('Phase 06 real DynamoDB Local allocation concurrency scenarios', () => {
  it('A: two 70-blanket allocations compete for 100 stock; exactly one reserves', async () => {
    const f = await fixtures(1, 2), a = await propose(f.shelters[0]!.id, f.centre.id, 70), b = await propose(f.shelters[1]!.id, f.centre.id, 70);
    const results = await Promise.all([approve(a.id), approve(b.id)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)!.body.error.code).toBe('INSUFFICIENT_STOCK');
    expect(await repos.inventory.get(f.stockId)).toMatchObject({ availableQuantity: 30, reservedQuantity: 70, receivedQuantity: 100, version: 2 });
    const tasks = [...await deliveries(a.id), ...await deliveries(b.id)]; expect(tasks).toHaveLength(1); expect(tasks[0]!.status).toBe('PENDING');
    expect([...await movements(a.id), ...await movements(b.id)]).toHaveLength(1);
  });
  it('B: 20 simultaneous approvals reserve exactly 50 once and create one task and movement', async () => {
    const f = await fixtures(), a = await propose(f.shelter.id, f.centre.id);
    const responses = await Promise.all(Array.from({ length: 20 }, () => approve(a.id)));
    expect(responses.filter((r) => r.status === 200)).toHaveLength(1); expect(responses.filter((r) => r.status === 409)).toHaveLength(19);
    expect(await repos.inventory.get(f.stockId)).toMatchObject({ availableQuantity: 50, reservedQuantity: 50, version: 2 });
    expect(await deliveries(a.id)).toHaveLength(1); expect(await movements(a.id)).toHaveLength(1);
    expect((await movements(a.id))[0]!.movementType).toBe('STOCK_RESERVED');
  });
  it('C: two centres cannot jointly exceed one shelter demand of 100', async () => {
    const f = await fixtures(2), a = await propose(f.shelter.id, f.centres[0]!.id, 70), b = await propose(f.shelter.id, f.centres[1]!.id, 70);
    const results = await Promise.all([approve(a.id), approve(b.id)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]); expect(results.find((r) => r.status === 409)!.body.error.code).toBe('INSUFFICIENT_DEMAND');
    const stock = await Promise.all(f.centres.map((c) => repos.inventory.get(inventoryId(c.id, 'BLANKET'))));
    expect(stock.reduce((n, s) => n + s!.reservedQuantity, 0)).toBe(70);
    const shortage = await get(`/api/v1/shelters/${f.shelter.id}/shortages`);
    expect(shortage.body.data.resources[0]).toMatchObject({ confirmedIncomingQuantity: 70, netUnmetDemand: 30 });
  });
  it('D: 20 concurrent cancellations release once and atomically cancel the pending delivery', async () => {
    const f = await fixtures(), a = await propose(f.shelter.id, f.centre.id); expect((await approve(a.id)).status).toBe(200);
    const responses = await Promise.all(Array.from({ length: 20 }, () => cancel(a.id)));
    expect(responses.filter((r) => r.status === 200)).toHaveLength(1); expect(responses.filter((r) => r.status === 409)).toHaveLength(19);
    expect(await repos.inventory.get(f.stockId)).toMatchObject({ availableQuantity: 100, reservedQuantity: 0, receivedQuantity: 100, version: 3 });
    expect((await deliveries(a.id))[0]!.status).toBe('CANCELLED');
    expect((await movements(a.id)).filter((m) => m.movementType === 'RESERVATION_RELEASED')).toHaveLength(1);
  });
  it('E: reducing demand from 100 to 40 exposes excess 40 on an approved 80 without stock changes', async () => {
    const f = await fixtures(), a = await propose(f.shelter.id, f.centre.id, 80); expect((await approve(a.id)).status).toBe(200);
    const before = await repos.inventory.get(f.stockId); expect((await changeDemand(f.shelter.id, 40)).status).toBe(200);
    const result = await get(`${path}/${a.id}`);
    expect(result.body.data).toMatchObject({ status: 'APPROVED', reviewRequired: true, suggestedReleaseQuantity: 40,
      review: { currentRequirementVersion: 2, excessCommitmentQuantity: 40, requirementChanged: true } });
    expect(await repos.inventory.get(f.stockId)).toEqual(before); expect((await deliveries(a.id))[0]!.status).toBe('PENDING');
    const reviews = await get(`${path}/review-required?shelterId=${f.shelter.id}&limit=100`);
    expect(reviews.body.data.items.map((row: { id: string }) => row.id)).toContain(a.id);
  });
  it('F: simultaneous approval and requirement reduction have serializable outcomes with review', async () => {
    const f = await fixtures(), a = await propose(f.shelter.id, f.centre.id, 80);
    const [approved, updated] = await Promise.all([approve(a.id), changeDemand(f.shelter.id, 40)]);
    expect(updated.status).toBe(200); expect([200, 409]).toContain(approved.status);
    const current = (await repos.allocations.get(a.id))!, stock = (await repos.inventory.get(f.stockId))!, result = await get(`${path}/${a.id}`);
    expect(result.body.data.reviewRequired).toBe(true);
    if (approved.status === 200) {
      expect(current.status).toBe('APPROVED'); expect(stock.reservedQuantity).toBe(80); expect(result.body.data.review.excessCommitmentQuantity).toBe(40);
    } else { expect(current.status).toBe('PROPOSED'); expect(stock.reservedQuantity).toBe(0); expect(await deliveries(a.id)).toHaveLength(0); }
    expect(stock.availableQuantity + stock.reservedQuantity).toBe(100);
  });
  it('G: approval versus proposal cancellation yields one consistent terminal or approved state', async () => {
    const f = await fixtures(), a = await propose(f.shelter.id, f.centre.id);
    const results = await Promise.all([approve(a.id), cancel(a.id, 1)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const current = (await repos.allocations.get(a.id))!, stock = (await repos.inventory.get(f.stockId))!, approved = current.status === 'APPROVED';
    expect(['APPROVED', 'CANCELLED']).toContain(current.status); expect(stock.reservedQuantity).toBe(approved ? 50 : 0);
    expect(stock.availableQuantity).toBe(approved ? 50 : 100); expect(await deliveries(a.id)).toHaveLength(approved ? 1 : 0);
    expect(await movements(a.id)).toHaveLength(approved ? 1 : 0);
  });
  it('H: a forced condition failure leaves allocation, stock, task, movement, audits, guard and replay unchanged', async () => {
    const f = await fixtures(), a = await propose(f.shelter.id, f.centre.id), beforeStock = await repos.inventory.get(f.stockId), beforeAudits = await repos.auditLogs.all();
    const beforeWork = await store.work(f.shelter.id); let prepared: AllocationChange | undefined;
    const capture = hooked(async (c) => { prepared = c; throw new Error('capture-only'); });
    await expect(capture.approve(await auth.authenticate(tokens['ngo-admin']!), a.id,
      { version: 1, requirementVersion: 1, acknowledgeRequirementChange: false }, 'rollback', 'rollback')).rejects.toThrow('capture-only');
    prepared!.inventoryVersion = 99;
    await expect(store.commit(prepared!)).rejects.toBeInstanceOf(AllocationTransactionConflict);
    expect((await repos.allocations.get(a.id))!.status).toBe('PROPOSED'); expect(await repos.inventory.get(f.stockId)).toEqual(beforeStock);
    expect(await deliveries(a.id)).toHaveLength(0); expect(await movements(a.id)).toHaveLength(0); expect(await repos.auditLogs.all()).toEqual(beforeAudits);
    expect((await store.work(f.shelter.id)).revision).toBe(beforeWork.revision); expect(await store.replay(prepared!.idempotency!.id)).toBeUndefined();
  });
});
