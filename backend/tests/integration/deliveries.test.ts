import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app';
import { AuthService } from '../../src/auth/service';
import { createCognitoTokenVerifier } from '../../src/auth/cognito';
import { createDynamoDBDocumentClient } from '../../src/config/dynamodb';
import { localConfiguration, waitForDatabase } from '../../src/database/local';
import { setupTable } from '../../src/database/table';
import { seedDemoData } from '../../src/database/seed';
import { seedAuthDemoUsers } from '../../src/database/auth-demo';
import { DEMO_ORGANIZATION_ID as org } from '../../src/database/demo-data';
import { createRepositories } from '../../src/repositories';
import { IdentityRepository } from '../../src/repositories/identity-repository';
import { DonationRepository } from '../../src/repositories/donation-repository';
import { DeliveryWorkflowRepository, DeliveryTransactionConflict, type DeliveryChange, type DeliveryWorkflowStore } from '../../src/repositories/delivery-workflow-repository';
import { DeliveryService } from '../../src/services/delivery-service';
import { inventoryId, type Delivery } from '../../src/models/entities';
import { cognitoConfig, issuer, jwt, jwks } from '../helpers/auth';

const local = localConfiguration({ ...process.env, NODE_ENV: 'test', DYNAMODB_ENDPOINT: process.env.DYNAMODB_TEST_ENDPOINT ?? 'http://127.0.0.1:8001' });
const client = createDynamoDBDocumentClient(local), table = `warmgrid-test-deliveries-${randomUUID()}`;
const config = cognitoConfig({ DYNAMODB_ENDPOINT: local.DYNAMODB_ENDPOINT!, DYNAMODB_TABLE_NAME: table, AUTH_RATE_LIMIT_PER_MINUTE: '6000' });
const repos = createRepositories(client, table, org), identities = new IdentityRepository(client, table);
const auth = new AuthService(config, { store: identities, verifier: createCognitoTokenVerifier(config, jwks) });
const store = new DeliveryWorkflowRepository(client, table, org), movementStore = new DonationRepository(client, table, org);
const service = new DeliveryService(config, (tenant) => new DeliveryWorkflowRepository(client, table, tenant));
const app = createApp(config, undefined, auth, undefined, undefined, undefined, service);
const admin = () => jwt({ sub: 'phase07-admin' }), manager = () => jwt({ sub: 'phase07-manager' }), donor = () => jwt({ sub: 'phase07-donor' });
const current = async (id: string) => (await repos.deliveries.get(id))!;
const get = (path: string, token = admin()) => request(app).get(`/api/v1${path}`).set('Authorization', `Bearer ${token}`);
const post = (path: string, body: object, token = admin(), key?: string) => {
  const r = request(app).post(`/api/v1${path}`).set('Authorization', `Bearer ${token}`); return (key ? r.set('Idempotency-Key', key) : r).send(body);
};
const action = (d: Delivery, operation: string, token: string, extra: object = {}, key?: string) => post(`/deliveries/${d.id}/${operation}`,
  { version: d.version, destinationRevision: d.destinationRevision ?? 1, ...extra }, token, key);
async function volunteer() {
  const id = `VOL-${randomUUID()}`, userId = `USR-${randomUUID()}`, subject = `volunteer-${randomUUID()}`, now = new Date().toISOString();
  await repos.users.create({ id: userId, organizationId: org, name: 'Fictional delivery volunteer', email: 'volunteer@phase07.example', role: 'VOLUNTEER', status: 'ACTIVE', version: 1, isDemo: true, createdAt: now, updatedAt: now });
  await repos.volunteers.create({ id, userId, organizationId: org, name: 'Fictional delivery volunteer', status: 'AVAILABLE', completedDeliveryCount: 0, version: 1, isDemo: true, createdAt: now, updatedAt: now });
  await identities.bindProvisionedIdentity({ issuer, subject, organizationId: org, userId });
  return { id, userId, token: jwt({ sub: subject }) };
}
async function shelter(demand = 100) {
  const original = (await repos.shelters.get('SH-105'))!, now = new Date().toISOString();
  return repos.shelters.create({ ...original, id: `SH-${randomUUID()}`, needed: demand, received: 0, requirements: [{ resourceType: 'BLANKET', requiredQuantity: demand, availableQuantity: 0 }],
    assignedManagerId: 'USR-MANAGER', version: 1, requirementVersion: 1, createdAt: now, updatedAt: now });
}
async function bundle(quantity = 40, stock = 100, demand = 100) {
  const s = await shelter(demand), original = (await repos.collectionCentres.get('CC-1'))!, now = new Date().toISOString();
  const c = await repos.collectionCentres.create({ ...original, id: `CC-${randomUUID()}`, createdAt: now, updatedAt: now });
  const stockId = inventoryId(c.id, 'BLANKET');
  await repos.inventory.create({ id: stockId, organizationId: org, collectionCentreId: c.id, resourceType: 'BLANKET', status: 'ACTIVE', availableQuantity: stock,
    receivedQuantity: stock, reservedQuantity: 0, inTransitQuantity: 0, distributedQuantity: 0, version: 1, isDemo: true, createdAt: now, updatedAt: now });
  const proposed = await post('/allocations', { shelterId: s.id, collectionCentreId: c.id, resourceType: 'BLANKET', quantity }); expect(proposed.status).toBe(201);
  const approved = await post(`/allocations/${proposed.body.data.id}/approve`, { version: 1, requirementVersion: 1 }); expect(approved.status).toBe(200);
  return { s, c, stockId, allocationId: proposed.body.data.id as string, d: await current(approved.body.data.deliveryId) };
}
async function claim(id: string, v: Awaited<ReturnType<typeof volunteer>>) { const r = await action(await current(id), 'claim', v.token); expect(r.status).toBe(200); return current(id); }
async function pickup(id: string, v: Awaited<ReturnType<typeof volunteer>>) {
  expect((await action(await current(id), 'pickup', v.token)).status).toBe(200);
  expect((await action(await current(id), 'pickup', admin(), { confirm: true })).status).toBe(200); return current(id);
}
async function transit(id: string, v: Awaited<ReturnType<typeof volunteer>>) { expect((await action(await current(id), 'start-transit', v.token)).status).toBe(200); return current(id); }
async function changeDemand(id: string, requiredQuantity: number) {
  const s = (await repos.shelters.get(id))!;
  return request(app).patch(`/api/v1/shelters/${id}/requirements`).set('Authorization', `Bearer ${admin()}`)
    .send({ version: s.version, requirements: [{ resourceType: 'BLANKET', requiredQuantity }] });
}
async function movements(id: string) {
  const all = []; let cursor: string | undefined;
  do { const p = await movementStore.movements(100, cursor); all.push(...p.items); cursor = p.cursor; } while (cursor);
  return all.filter((m) => m.deliveryId === id);
}
function reroute(d: Delivery, allocationVersion: number, target: Awaited<ReturnType<typeof shelter>>) {
  return action(d, 'reassign', admin(), { allocationVersion, shelterId: target.id, requirementVersion: target.requirementVersion ?? target.version, reason: 'NGO approved whole-bundle reroute' });
}
beforeAll(async () => {
  console.info(`Delivery integration table retained: ${table}`);
  await waitForDatabase(client, 3); await setupTable(client, table); await seedDemoData(client, table); await seedAuthDemoUsers(client, table);
  for (const [subject, userId] of [['phase07-admin', 'USR-ADMIN'], ['phase07-manager', 'USR-MANAGER'], ['phase07-donor', 'USR-DONOR'], ['phase07-legacy', 'USR-V1']])
    await identities.bindProvisionedIdentity({ issuer, subject: subject!, organizationId: org, userId: userId! });
});

describe('Phase 07 transaction integrity, permissions and persistent retries', () => {
  function hooked(hook: (c: DeliveryChange) => Promise<void>) {
    return new DeliveryService(config, (tenant): DeliveryWorkflowStore => {
      const actual = new DeliveryWorkflowRepository(client, table, tenant);
      return { repo: actual.repo.bind(actual), work: actual.work.bind(actual), assignment: actual.assignment.bind(actual),
        replay: actual.replay.bind(actual), history: actual.history.bind(actual), commit: async (c) => { await hook(c); await actual.commit(c); } };
    });
  }
  it('supports offline preference without letting availability edits clear assignment or custody', async () => {
    const f = await bundle(), v = await volunteer();
    const availability = (version: number, value: string) => request(app).patch('/api/v1/volunteers/me/availability').set('Authorization', `Bearer ${v.token}`)
      .send({ version, availability: value });
    expect((await availability(1, 'OFFLINE')).status).toBe(200); expect((await action(f.d, 'claim', v.token)).body.error.code).toBe('VOLUNTEER_BUSY');
    expect((await availability(2, 'AVAILABLE')).status).toBe(200); await claim(f.d.id, v);
    const busy = (await repos.volunteers.get(v.id))!;
    const preference = await availability(busy.version, 'OFFLINE'); expect(preference.status).toBe(200);
    expect(preference.body.data).toMatchObject({ availability: 'BUSY', activeDeliveryId: f.d.id, availabilityAfterDelivery: 'OFFLINE' });
    await pickup(f.d.id, v); await transit(f.d.id, v); await action(await current(f.d.id), 'complete', v.token);
    expect((await action(await current(f.d.id), 'complete', admin(), { confirm: true })).status).toBe(200);
    expect((await repos.volunteers.get(v.id))!.status).toBe('OFFLINE');
    const invalid = await request(app).patch('/api/v1/volunteers/me/availability').set('Authorization', `Bearer ${v.token}`)
      .send({ version: 99, availability: 'AVAILABLE', completedDeliveryCount: 999 }); expect(invalid.status).toBe(400);
  });
  it('requires volunteer initiation and authorized confirmation for pickup, completion and return', async () => {
    const f = await bundle(), v = await volunteer(), other = await volunteer(); await claim(f.d.id, v);
    expect((await action(await current(f.d.id), 'pickup', admin(), { confirm: true })).body.error.code).toBe('CONFIRMATION_NOT_REQUESTED');
    expect((await action(await current(f.d.id), 'pickup', v.token, { confirm: true })).status).toBe(403);
    expect((await action(await current(f.d.id), 'pickup', other.token)).status).toBe(404);
    expect((await action(await current(f.d.id), 'pickup', manager(), { confirm: true })).status).toBe(403);
    await pickup(f.d.id, v); await transit(f.d.id, v);
    expect((await action(await current(f.d.id), 'complete', admin(), { confirm: true })).body.error.code).toBe('CONFIRMATION_NOT_REQUESTED');
    expect((await action(await current(f.d.id), 'complete', v.token, { confirm: true })).status).toBe(403);
    expect((await action(await current(f.d.id), 'complete', donor(), { confirm: true })).status).toBe(403);
    expect((await repos.shelters.get(f.s.id))!.received).toBe(0);
  });
  it('retains failed bundle custody and commitment until authorized physical return', async () => {
    const f = await bundle(), v = await volunteer(); await claim(f.d.id, v); await pickup(f.d.id, v);
    const before = await repos.inventory.get(f.stockId);
    expect((await action(await current(f.d.id), 'fail', v.token, { reason: 'Destination inaccessible' })).status).toBe(200);
    expect(await repos.inventory.get(f.stockId)).toEqual(before);
    expect((await current(f.d.id))).toMatchObject({ status: 'FAILED', failureReason: 'Destination inaccessible', originalShelterId: f.s.id, custodyStatus: 'WITH_VOLUNTEER' });
    expect((await repos.volunteers.get(v.id))).toMatchObject({ status: 'BUSY', custodyDeliveryId: f.d.id });
    expect((await get(`/shelters/${f.s.id}/shortages`)).body.data.resources[0].confirmedIncomingQuantity).toBe(40);
    expect((await action(await current(f.d.id), 'unclaim', v.token)).status).toBe(409);
    expect((await action(await current(f.d.id), 'return', admin(), { confirm: true })).body.error.code).toBe('CONFIRMATION_NOT_REQUESTED');
    await action(await current(f.d.id), 'return', v.token);
    expect((await action(await current(f.d.id), 'return', v.token, { confirm: true })).status).toBe(403);
    expect((await action(await current(f.d.id), 'return', admin(), { confirm: true })).status).toBe(200);
    expect((await get(`/shelters/${f.s.id}/shortages`)).body.data.resources[0].confirmedIncomingQuantity).toBe(0);
    expect((await repos.volunteers.get(v.id))!.completedDeliveryCount).toBe(0);
    expect((await current(f.d.id)).custodyStatus).toBe('RETURNED');
  });
  it('replays concurrent keyed claims, requests, pickup and completion without duplicate records', async () => {
    const f = await bundle(), v = await volunteer();
    const claims = await Promise.all(Array.from({ length: 10 }, () => action(f.d, 'claim', v.token, {}, 'claim-key')));
    expect(claims.map((r) => r.status)).toEqual(Array(10).fill(200)); for (const r of claims) expect(r.body).toEqual(claims[0]!.body);
    const d = await current(f.d.id), requested = await action(d, 'pickup', v.token, {}, 'request-key'); expect(requested.status).toBe(200);
    expect((await action(d, 'pickup', v.token, {}, 'request-key')).body).toEqual(requested.body);
    const ready = await current(f.d.id), pickups = await Promise.all(Array.from({ length: 10 }, () => action(ready, 'pickup', admin(), { confirm: true }, 'pickup-key')));
    expect(pickups.map((r) => r.status)).toEqual(Array(10).fill(200));
    const old = ready;
    expect((await action(old, 'pickup', admin(), { confirm: false }, 'pickup-key')).body.error.code).toBe('IDEMPOTENCY_MISMATCH');
    await transit(f.d.id, v); await action(await current(f.d.id), 'complete', v.token); const complete = await current(f.d.id);
    const completions = await Promise.all(Array.from({ length: 10 }, () => action(complete, 'complete', admin(), { confirm: true }, 'complete-key')));
    expect(completions.map((r) => r.status)).toEqual(Array(10).fill(200));
    expect((await movements(f.d.id)).map((m) => m.movementType).sort()).toEqual(['DELIVERED', 'PICKED_UP']);
    const fresh = new DeliveryService(config, (tenant) => new DeliveryWorkflowRepository(client, table, tenant));
    const replay = await fresh.perform(await auth.authenticate(admin()), old.id, 'pickup', { version: old.version, destinationRevision: 1, confirm: true }, 'pickup-key', 'fresh-instance');
    expect(replay.record).toEqual(pickups[0]!.body.data); expect((await repos.volunteers.get(v.id))!.completedDeliveryCount).toBe(1);
  });
  it('rolls back a pickup condition failure including stock, delivery, allocation, custody, history, guards and replay', async () => {
    const f = await bundle(), v = await volunteer(); await claim(f.d.id, v); await action(await current(f.d.id), 'pickup', v.token);
    const d = await current(f.d.id), before = { d, stock: await repos.inventory.get(f.stockId), v: await repos.volunteers.get(v.id), a: await repos.allocations.get(f.allocationId),
      history: (await get(`/deliveries/${d.id}/history?limit=100`)).body.data, audits: await repos.auditLogs.all(), work: await store.work([f.s.id]) };
    let captured: DeliveryChange | undefined;
    const capture = hooked(async (change) => { captured = change; throw new Error('capture-only'); });
    await expect(capture.perform(await auth.authenticate(admin()), d.id, 'pickup', { version: d.version, destinationRevision: 1, confirm: true }, 'rollback-key', 'rollback')).rejects.toThrow('capture-only');
    captured!.entities.find((e) => e.type === 'Inventory')!.minimum!.quantity = 99999;
    await expect(store.commit(captured!)).rejects.toBeInstanceOf(DeliveryTransactionConflict);
    expect(await current(d.id)).toEqual(before.d); expect(await repos.inventory.get(f.stockId)).toEqual(before.stock);
    expect(await repos.volunteers.get(v.id)).toEqual(before.v); expect(await repos.allocations.get(f.allocationId)).toEqual(before.a);
    expect((await get(`/deliveries/${d.id}/history?limit=100`)).body.data).toEqual(before.history); expect(await repos.auditLogs.all()).toEqual(before.audits);
    expect((await store.work([f.s.id])).revisions).toEqual(before.work.revisions); expect(await store.replay(captured!.idempotency!.id)).toBeUndefined();
    expect(await movements(d.id)).toEqual([]);
  });
  it('prevents pre-assignment access to sensitive delivery information and hides other assignments', async () => {
    const f = await bundle(), v = await volunteer(), other = await volunteer();
    const preview = await get(`/deliveries/${f.d.id}`, v.token); expect(preview.status).toBe(200);
    for (const field of ['destination', 'collectionCentre', 'volunteerId', 'allocationId', 'organizationId', 'pickupRequestedBy']) expect(preview.body.data[field]).toBeUndefined();
    expect((await get(`/deliveries/${f.d.id}/history`, v.token)).status).toBe(404);
    await claim(f.d.id, v); expect((await get(`/deliveries/${f.d.id}`, v.token)).body.data.destination.id).toBe(f.s.id);
    expect((await get(`/deliveries/${f.d.id}`, other.token)).status).toBe(404);
    expect((await get(`/volunteers/${v.id}`, other.token)).status).toBe(404); expect((await get('/volunteers', v.token)).status).toBe(403);
    expect((await get('/deliveries', donor())).status).toBe(403); expect((await get('/volunteers/me', donor())).status).toBe(403);
  });
  it('revokes manager destination access and rejects a confirmation after assignment changes before commit', async () => {
    const f = await bundle(), v = await volunteer(); await claim(f.d.id, v); await pickup(f.d.id, v); await transit(f.d.id, v); await action(await current(f.d.id), 'complete', v.token);
    const d = await current(f.d.id), stock = await repos.inventory.get(f.stockId); let changed = false;
    const racing = hooked(async () => {
      if (changed) return; changed = true; const s = (await repos.shelters.get(f.s.id))!;
      await repos.shelters.replace({ ...s, assignedManagerId: null }, s.version);
    });
    await expect(racing.perform(await auth.authenticate(manager()), d.id, 'complete', { version: d.version, destinationRevision: 1, confirm: true }, undefined, 'manager-race')).rejects.toMatchObject({ statusCode: 404 });
    expect(await repos.inventory.get(f.stockId)).toEqual(stock); expect((await repos.shelters.get(f.s.id))!.received).toBe(0);
  });
  it('prevents two reroutes from consuming the same target demand across different centres', async () => {
    const first = await bundle(50), second = await bundle(50), target = await shelter(50), a = await volunteer(), b = await volunteer();
    await claim(first.d.id, a); await pickup(first.d.id, a); await transit(first.d.id, a);
    await claim(second.d.id, b); await pickup(second.d.id, b); await transit(second.d.id, b);
    const before = [await repos.inventory.get(first.stockId), await repos.inventory.get(second.stockId)];
    const results = await Promise.all([reroute(await current(first.d.id), (await repos.allocations.get(first.allocationId))!.version, target),
      reroute(await current(second.d.id), (await repos.allocations.get(second.allocationId))!.version, target)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await get(`/shelters/${target.id}/shortages`)).body.data.resources[0].confirmedIncomingQuantity).toBe(50);
    expect([await repos.inventory.get(first.stockId), await repos.inventory.get(second.stockId)]).toEqual(before);
  });
  it('requires whole-bundle target demand and never splits a delivery or changes stock on rejection', async () => {
    const f = await bundle(50), target = await shelter(30), v = await volunteer(); await claim(f.d.id, v); const before = await repos.inventory.get(f.stockId);
    expect((await reroute(await current(f.d.id), (await repos.allocations.get(f.allocationId))!.version, target)).body.error.code).toBe('INSUFFICIENT_DEMAND');
    expect((await current(f.d.id)).quantity).toBe(50); expect(await repos.inventory.get(f.stockId)).toEqual(before);
    expect((await get(`/deliveries/${f.d.id}/alternatives?limit=100`, v.token)).body.data.items.map((s: { id: string }) => s.id)).not.toContain(target.id);
  });
  it('requires a fresh volunteer pickup request after an NGO reconfirms changed demand at the same shelter', async () => {
    const f = await bundle(), v = await volunteer(); await claim(f.d.id, v); await action(await current(f.d.id), 'pickup', v.token);
    expect((await changeDemand(f.s.id, 80)).status).toBe(200); const d = await current(f.d.id);
    expect((await action(d, 'pickup', admin(), { confirm: true })).body.error.code).toBe('DELIVERY_REVIEW_REQUIRED');
    const refreshed = (await repos.shelters.get(f.s.id))!;
    expect((await reroute(d, (await repos.allocations.get(f.allocationId))!.version, refreshed)).status).toBe(200);
    expect((await action(await current(d.id), 'pickup', admin(), { confirm: true })).body.error.code).toBe('CONFIRMATION_NOT_REQUESTED');
    await pickup(d.id, v); expect((await current(d.id)).destinationRevision).toBe(2);
  });
  it('records history, audits and completed volunteer history without manufacturing legacy events', async () => {
    const legacy = jwt({ sub: 'phase07-legacy' });
    expect((await get('/volunteers/me', legacy)).body.data).toMatchObject({ id: 'VOL-1', availability: 'BUSY', activeDeliveryId: 'DL-2' });
    expect((await get('/deliveries/DL-2', legacy)).body.data.status).toBe('IN_TRANSIT');
    expect((await get('/deliveries/DL-2/history', legacy)).body.data.items).toEqual([]);
    const f = await bundle(), v = await volunteer(); const claimed = await request(app).post(`/api/v1/deliveries/${f.d.id}/claim`)
      .set('Authorization', `Bearer ${v.token}`).set('X-Request-ID', 'phase07-claim-audit').send({ version: f.d.version, destinationRevision: 1 });
    expect(claimed.status).toBe(200); await pickup(f.d.id, v); await transit(f.d.id, v); await action(await current(f.d.id), 'complete', v.token);
    await action(await current(f.d.id), 'complete', admin(), { confirm: true });
    const history = await get(`/deliveries/${f.d.id}/history?limit=100`, v.token);
    expect(history.body.data.items.map((e: { event: string }) => e.event)).toContain('DELIVERY_CREATED');
    expect(history.body.data.items.filter((e: { event: string }) => e.event === 'DELIVERY_CLAIMED')).toHaveLength(1);
    expect((await repos.auditLogs.all()).filter((a) => a.correlationId === 'phase07-claim-audit')).toEqual([expect.objectContaining({ action: 'DELIVERY_CLAIMED', actorUserId: v.userId, targetId: f.d.id })]);
    const mine = await get('/volunteers/me/history?limit=100', v.token); expect(mine.body.data.items.some((e: { deliveryId: string }) => e.deliveryId === f.d.id)).toBe(true);
    expect((await get('/volunteers/me/deliveries?limit=100', v.token)).body.data.items).toEqual([]);
  });
  it('isolates tenant records and binds cursors to identity, endpoint, filters and page size', async () => {
    const f = await bundle(), v = await volunteer(), foreign = createRepositories(client, table, 'FOREIGN-DELIVERY-ORG');
    await foreign.deliveries.create({ ...f.d, id: 'FOREIGN-DELIVERY', organizationId: 'FOREIGN-DELIVERY-ORG' });
    expect((await get('/deliveries/FOREIGN-DELIVERY')).status).toBe(404);
    expect((await action({ ...f.d, id: 'FOREIGN-DELIVERY' }, 'claim', v.token)).status).toBe(404);
    const first = await get('/deliveries?limit=1'), cursor = first.body.data.nextCursor; expect(cursor).toBeTypeOf('string');
    expect((await get(`/deliveries?limit=2&cursor=${encodeURIComponent(cursor)}`)).status).toBe(400);
    expect((await get(`/deliveries/available?limit=1&cursor=${encodeURIComponent(cursor)}`)).status).toBe(400);
    expect((await get(`/deliveries?limit=1&cursor=${encodeURIComponent(cursor)}`, v.token)).status).toBe(400);
    expect((await get('/deliveries?organizationId=FOREIGN-DELIVERY-ORG')).status).toBe(400);
  });
  it('preserves conservation for every tested inventory bucket', async () => {
    for (const i of await repos.inventory.all()) {
      expect(i.receivedQuantity).toBe(i.availableQuantity + i.reservedQuantity + i.inTransitQuantity + i.distributedQuantity);
      expect(Math.min(i.availableQuantity, i.reservedQuantity, i.inTransitQuantity, i.distributedQuantity)).toBeGreaterThanOrEqual(0);
    }
  });
});
afterAll(() => client.destroy());

describe('Phase 07 mandatory real DynamoDB Local concurrency scenarios', () => {
  it('A: twenty volunteers compete for one delivery; one assignment and no inventory mutation', async () => {
    const f = await bundle(), volunteers = await Promise.all(Array.from({ length: 20 }, () => volunteer())), stock = await repos.inventory.get(f.stockId);
    const results = await Promise.all(volunteers.map((v) => action(f.d, 'claim', v.token)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1); expect(results.filter((r) => r.status === 409)).toHaveLength(19);
    const saved = await current(f.d.id); expect(saved.status).toBe('CLAIMED');
    for (const v of volunteers) expect((await repos.volunteers.get(v.id))!.status).toBe(v.id === saved.volunteerId ? 'BUSY' : 'AVAILABLE');
    expect(await repos.inventory.get(f.stockId)).toEqual(stock);
    const winner = volunteers.find((v) => v.id === saved.volunteerId)!; expect(await store.assignment(winner.userId)).toBe(f.d.id);
  });
  it('B: one volunteer competes for five deliveries and receives exactly one active assignment', async () => {
    const bundles = await Promise.all(Array.from({ length: 5 }, () => bundle())), v = await volunteer();
    const results = await Promise.all(bundles.map((f) => action(f.d, 'claim', v.token)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1); expect(results.filter((r) => r.status === 409)).toHaveLength(4);
    const saved = await Promise.all(bundles.map((f) => current(f.d.id))); expect(saved.filter((d) => d.volunteerId === v.id)).toHaveLength(1);
    expect(saved.filter((d) => d.status === 'PENDING')).toHaveLength(4);
  });
  it('C: twenty authorized pickup confirmations move reserved stock into transit exactly once', async () => {
    const f = await bundle(), v = await volunteer(); await claim(f.d.id, v);
    expect((await action(await current(f.d.id), 'pickup', v.token)).status).toBe(200); const d = await current(f.d.id);
    const results = await Promise.all(Array.from({ length: 20 }, () => action(d, 'pickup', admin(), { confirm: true })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1); expect(results.filter((r) => r.status === 409)).toHaveLength(19);
    expect(await repos.inventory.get(f.stockId)).toMatchObject({ availableQuantity: 60, reservedQuantity: 0, inTransitQuantity: 40, receivedQuantity: 100 });
    expect((await repos.volunteers.get(v.id))!.custodyDeliveryId).toBe(d.id);
    expect((await movements(d.id)).filter((m) => m.movementType === 'PICKED_UP')).toHaveLength(1);
  });
  it('D: twenty authorized completions produce one shelter receipt, count and delivered movement', async () => {
    const f = await bundle(), v = await volunteer(); await claim(f.d.id, v); await pickup(f.d.id, v); await transit(f.d.id, v);
    expect((await action(await current(f.d.id), 'complete', v.token)).status).toBe(200); const d = await current(f.d.id);
    const results = await Promise.all(Array.from({ length: 20 }, () => action(d, 'complete', manager(), { confirm: true })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1); expect(results.filter((r) => r.status === 409)).toHaveLength(19);
    expect(await repos.inventory.get(f.stockId)).toMatchObject({ availableQuantity: 60, inTransitQuantity: 0, distributedQuantity: 40 });
    expect((await repos.shelters.get(f.s.id))!.received).toBe(40);
    expect(await repos.volunteers.get(v.id)).toMatchObject({ status: 'AVAILABLE', completedDeliveryCount: 1 });
    expect(await store.assignment(v.userId)).toBeUndefined(); expect((await current(d.id)).status).toBe('DELIVERED');
    expect((await movements(d.id)).filter((m) => m.movementType === 'DELIVERED')).toHaveLength(1);
    expect((await get(`/shelters/${f.s.id}/shortages`)).body.data.resources[0]).toMatchObject({ availableQuantity: 40, confirmedIncomingQuantity: 0, netUnmetDemand: 60 });
  });
  it('E: claim versus allocation cancellation has only a consistent claimed or cancelled outcome', async () => {
    const f = await bundle(), v = await volunteer();
    const results = await Promise.all([action(f.d, 'claim', v.token), post(`/allocations/${f.allocationId}/cancel`, { version: 2, reason: 'NGO cancellation race' })]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const d = await current(f.d.id), claimed = d.status === 'CLAIMED';
    expect(['CLAIMED', 'CANCELLED']).toContain(d.status);
    expect(await repos.inventory.get(f.stockId)).toMatchObject({ availableQuantity: claimed ? 60 : 100, reservedQuantity: claimed ? 40 : 0 });
    expect((await repos.volunteers.get(v.id))!.status).toBe(claimed ? 'BUSY' : 'AVAILABLE');
  });
  it('F: pickup confirmation versus unclaim never leaves unassigned picked-up resources', async () => {
    const f = await bundle(), v = await volunteer(); await claim(f.d.id, v); await action(await current(f.d.id), 'pickup', v.token); const d = await current(f.d.id);
    const results = await Promise.all([action(d, 'pickup', admin(), { confirm: true }), action(d, 'unclaim', v.token)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]); const saved = await current(d.id), pickedUp = saved.status === 'PICKED_UP';
    expect(['PICKED_UP', 'PENDING']).toContain(saved.status); expect(saved.volunteerId).toBe(pickedUp ? v.id : undefined);
    expect((await repos.volunteers.get(v.id))!.status).toBe(pickedUp ? 'BUSY' : 'AVAILABLE');
    expect(await repos.inventory.get(f.stockId)).toMatchObject({ reservedQuantity: pickedUp ? 0 : 40, inTransitQuantity: pickedUp ? 40 : 0 });
  });
  it('G: reduced original demand reroutes a whole in-transit bundle with unchanged stock and custody', async () => {
    const f = await bundle(50, 100, 50), target = await shelter(50), v = await volunteer(); await claim(f.d.id, v); await pickup(f.d.id, v); await transit(f.d.id, v);
    expect((await changeDemand(f.s.id, 0)).status).toBe(200);
    const before = await repos.inventory.get(f.stockId), volunteerBefore = await repos.volunteers.get(v.id), d = await current(f.d.id), allocation = (await repos.allocations.get(f.allocationId))!;
    expect((await get(`/deliveries/${d.id}`, v.token)).body.data.reviewRequired).toBe(true);
    expect((await get(`/deliveries/${d.id}/alternatives?limit=100`, v.token)).body.data.items.map((s: { id: string }) => s.id)).toContain(target.id);
    const result = await reroute(d, allocation.version, target); expect(result.status).toBe(200);
    expect(result.body.data).toMatchObject({ shelterId: target.id, originalShelterId: f.s.id, destinationRevision: 2, status: 'IN_TRANSIT', custodyStatus: 'WITH_VOLUNTEER' });
    expect(await repos.inventory.get(f.stockId)).toEqual(before); expect(await repos.volunteers.get(v.id)).toEqual(volunteerBefore);
    expect((await get(`/shelters/${f.s.id}/shortages`)).body.data.resources[0].confirmedIncomingQuantity).toBe(0);
    expect((await get(`/shelters/${target.id}/shortages`)).body.data.resources[0].confirmedIncomingQuantity).toBe(50);
  });
  it('H: reassignment versus completion cannot deliver to two shelters; old destination revisions fail', async () => {
    const f = await bundle(), target = await shelter(), v = await volunteer(); await claim(f.d.id, v); await pickup(f.d.id, v); await transit(f.d.id, v);
    await action(await current(f.d.id), 'complete', v.token); const d = await current(f.d.id), a = (await repos.allocations.get(f.allocationId))!;
    const results = await Promise.all([reroute(d, a.version, target), action(d, 'complete', admin(), { confirm: true })]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const saved = await current(d.id), original = (await repos.shelters.get(f.s.id))!, destination = (await repos.shelters.get(target.id))!;
    expect(original.received + destination.received).toBe(saved.status === 'DELIVERED' ? 40 : 0);
    if (saved.status !== 'DELIVERED') {
      expect((await action(d, 'complete', admin(), { confirm: true })).body.error.code).toBe('STALE_DESTINATION');
      await action(saved, 'complete', v.token); expect((await action(await current(d.id), 'complete', admin(), { confirm: true })).status).toBe(200);
      expect((await repos.shelters.get(target.id))!.received).toBe(40); expect((await repos.shelters.get(f.s.id))!.received).toBe(0);
    }
    expect((await movements(d.id)).filter((m) => m.movementType === 'DELIVERED')).toHaveLength(1);
  });
  it('I: concurrent physical return confirmations restore stock exactly once', async () => {
    const f = await bundle(), v = await volunteer(); await claim(f.d.id, v); await pickup(f.d.id, v);
    expect((await action(await current(f.d.id), 'fail', v.token, { reason: 'Road access blocked' })).status).toBe(200);
    expect(await repos.inventory.get(f.stockId)).toMatchObject({ availableQuantity: 60, inTransitQuantity: 40 });
    await action(await current(f.d.id), 'return', v.token); const d = await current(f.d.id);
    const results = await Promise.all(Array.from({ length: 20 }, () => action(d, 'return', admin(), { confirm: true })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1); expect(results.filter((r) => r.status === 409)).toHaveLength(19);
    expect(await repos.inventory.get(f.stockId)).toMatchObject({ availableQuantity: 100, reservedQuantity: 0, inTransitQuantity: 0, distributedQuantity: 0 });
    expect((await current(d.id)).status).toBe('RETURNED'); expect((await repos.allocations.get(f.allocationId))!.status).toBe('CANCELLED');
    expect((await repos.volunteers.get(v.id))!.activeDeliveryId).toBeUndefined(); expect((await movements(d.id)).filter((m) => m.movementType === 'RETURNED')).toHaveLength(1);
  });
  it('J: full 100-stock/40-bundle lifecycle conserves inventory at every step and receives once', async () => {
    const f = await bundle(), v = await volunteer();
    const assertStock = async (available: number, reserved: number, inTransit: number, distributed: number) => {
      const s = (await repos.inventory.get(f.stockId))!; expect(s).toMatchObject({ availableQuantity: available, reservedQuantity: reserved, inTransitQuantity: inTransit, distributedQuantity: distributed, receivedQuantity: 100 });
      expect(s.receivedQuantity).toBe(s.availableQuantity + s.reservedQuantity + s.inTransitQuantity + s.distributedQuantity);
    };
    await assertStock(60, 40, 0, 0); await claim(f.d.id, v); await assertStock(60, 40, 0, 0);
    await pickup(f.d.id, v); await assertStock(60, 0, 40, 0); await transit(f.d.id, v); await assertStock(60, 0, 40, 0);
    await action(await current(f.d.id), 'complete', v.token); expect((await action(await current(f.d.id), 'complete', admin(), { confirm: true })).status).toBe(200);
    await assertStock(60, 0, 0, 40); expect((await repos.shelters.get(f.s.id))!.received).toBe(40);
    expect((await action(await current(f.d.id), 'complete', admin(), { confirm: true })).status).toBe(409);
    expect((await repos.shelters.get(f.s.id))!.received).toBe(40);
  });
});
