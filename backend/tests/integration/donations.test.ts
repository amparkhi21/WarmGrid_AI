import { randomUUID } from 'node:crypto';
import request, { type Response } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { createApp } from '../../src/app';
import { AuthService } from '../../src/auth/service';
import { createDynamoDBDocumentClient } from '../../src/config/dynamodb';
import { localConfiguration, waitForDatabase } from '../../src/database/local';
import { setupTable } from '../../src/database/table';
import { seedDemoData } from '../../src/database/seed';
import { seedAuthDemoUsers } from '../../src/database/auth-demo';
import { DEMO_ORGANIZATION_ID as org } from '../../src/database/demo-data';
import { createRepositories } from '../../src/repositories';
import { DonationRepository, DonationTransactionConflict, type DonationChange, type DonationStore } from '../../src/repositories/donation-repository';
import { IdentityRepository } from '../../src/repositories/identity-repository';
import { DonationService } from '../../src/services/donation-service';
import { inventoryId, type ResourceType } from '../../src/models/entities';
import { toItem } from '../../src/repositories/keys';
import { toFrontendDonation } from '../../src/integrations/frontend-dto';
import { demoConfig } from '../helpers/auth';

const local = localConfiguration({ ...process.env, NODE_ENV: 'test', DYNAMODB_ENDPOINT: process.env.DYNAMODB_TEST_ENDPOINT ?? 'http://127.0.0.1:8001' });
const client = createDynamoDBDocumentClient(local), table = `warmgrid-test-donations-${randomUUID()}`;
const config = demoConfig({ DYNAMODB_ENDPOINT: local.DYNAMODB_ENDPOINT!, DYNAMODB_TABLE_NAME: table, AUTH_RATE_LIMIT_PER_MINUTE: '6000', DEMO_LOGIN_RATE_LIMIT_PER_MINUTE: '100' });
const repos = createRepositories(client, table, org), store = new DonationRepository(client, table, org);
const auth = new AuthService(config, { store: new IdentityRepository(client, table) });
const service = new DonationService(config, (tenant) => new DonationRepository(client, table, tenant));
const app = createApp(config, undefined, auth, undefined, service);
const tokens: Record<string, string> = {}, path = '/api/v1/donations', inventoryPath = '/api/v1/inventory';
const bearer = (role = 'ngo-admin') => `Bearer ${tokens[role]}`;
const post = (url: string, body: object = {}, role = 'ngo-admin', key?: string) => {
  const req = request(app).post(url).set('Authorization', bearer(role));
  if (key) req.set('Idempotency-Key', key);
  return req.send(body);
};
const get = (url: string) => request(app).get(url).set('Authorization', bearer());
async function create(quantity = 50, centre = 'CC-1', resourceType: ResourceType = 'BLANKET', key?: string) {
  const result = await post(path, { collectionCentreId: centre, resourceType, quantity }, 'donor', key);
  expect(result.status).toBe(201); return result.body.data as { id: string; status: string };
}
async function centre() {
  const parent = (await repos.collectionCentres.get('CC-1'))!, id = `CC-${randomUUID()}`;
  await repos.collectionCentres.create({ ...parent, id }); return id;
}
async function allMovements() {
  const result = []; let cursor: string | undefined;
  do { const page = await store.movements(100, cursor); result.push(...page.items); cursor = page.cursor; } while (cursor);
  return result;
}
async function receiptMovements(id: string) { return (await allMovements()).filter((m) => m.donationId === id); }
function hooked(hook: (change: DonationChange) => Promise<void>) {
  return new DonationService(config, (tenant): DonationStore => {
    const actual = new DonationRepository(client, table, tenant);
    return { repo: actual.repo.bind(actual), replay: actual.replay.bind(actual), movements: actual.movements.bind(actual),
      commit: async (change) => { await hook(change); await actual.commit(change); } };
  });
}
beforeAll(async () => {
  console.info(`Donation integration table retained: ${table}`);
  await waitForDatabase(client, 3); await setupTable(client, table); await seedDemoData(client, table); await seedAuthDemoUsers(client, table);
  for (const identityId of ['ngo-admin', 'donor', 'shelter-manager', 'volunteer']) {
    const response = await request(app).post('/api/v1/auth/demo-login').send({ identityId });
    expect(response.status).toBe(200); tokens[identityId] = response.body.data.accessToken as string;
  }
});
afterAll(() => client.destroy());

describe('real DynamoDB Local donation transactions and authenticated APIs', () => {
  it('preserves historical stock and creates no manufactured movement history', async () => {
    expect(await allMovements()).toEqual([]);
    const summary = await get(`${inventoryPath}/summary?limit=1`);
    expect(summary.body.data).toMatchObject({ recordCount: 18, totals: { totalReceivedQuantity: 1270, availableQuantity: 1060, reservedQuantity: 80, inTransitQuantity: 60, distributedQuantity: 70 } });
    const legacy = await get(`${path}/DN-1`);
    expect(legacy.status).toBe(200); expect(legacy.body.data.receivedAt).toBeNull();
    expect(legacy.body.data).toMatchObject(toFrontendDonation((await repos.donations.get('DN-1'))!, (await repos.collectionCentres.get('CC-1'))!));
  });
  it('creates pending, retrieves own and cancels without altering stock', async () => {
    const before = await repos.inventory.all(), d = await create();
    expect(d.status).toBe('PENDING'); expect(await repos.inventory.all()).toEqual(before);
    const own = await request(app).get(`${path}/${d.id}`).set('Authorization', bearer('donor'));
    expect(own.status).toBe(200); expect(own.body.data.donorId).toBe('USR-DONOR');
    expect((await post(`${path}/${d.id}/cancel`, {}, 'donor')).body.data.status).toBe('CANCELLED');
    expect((await post(`${path}/${d.id}/receive`)).status).toBe(409);
    expect(await repos.inventory.all()).toEqual(before); expect(await receiptMovements(d.id)).toHaveLength(0);
  });
  it('receives once and records complete atomic movement and correlated audits', async () => {
    const before = (await repos.inventory.get('CC-1_BLANKET'))!, d = await create(7);
    const response = await request(app).post(`${path}/${d.id}/receive`).set('Authorization', bearer()).set('X-Request-ID', 'integration-receipt').send({});
    expect(response.status).toBe(200); expect(response.body.data).toMatchObject({ status: 'RECEIVED', version: 2, receivedBy: 'USR-ADMIN' });
    const after = (await repos.inventory.get('CC-1_BLANKET'))!;
    expect(after.availableQuantity).toBe(before.availableQuantity + 7); expect(after.receivedQuantity).toBe(before.receivedQuantity + 7);
    expect(await receiptMovements(d.id)).toEqual([expect.objectContaining({ centreId: 'CC-1', quantity: 7, actorId: 'USR-ADMIN', correlationId: 'integration-receipt', movementType: 'DONATION_RECEIVED' })]);
    const audits = await repos.auditLogs.all();
    expect(audits.filter((a) => a.correlationId === 'integration-receipt').map((a) => a.action).sort()).toEqual(['DONATION_RECEIVED', 'INVENTORY_INCREASED']);
    expect((await post(`${path}/${d.id}/cancel`)).status).toBe(409);
    expect((await post(`${path}/${d.id}/receive`, {}, 'ngo-admin', 'new-key')).status).toBe(409);
    expect(await repos.inventory.get('CC-1_BLANKET')).toEqual(after);
  });
  it('mandatory: 20 concurrent receipts of one 50-blanket donation mutate stock exactly once', async () => {
    const before = (await repos.inventory.get('CC-1_BLANKET'))!, d = await create(50);
    const results = await Promise.all(Array.from({ length: 20 }, () => post(`${path}/${d.id}/receive`)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(19);
    const after = (await repos.inventory.get('CC-1_BLANKET'))!;
    expect(after.availableQuantity - before.availableQuantity).toBe(50); expect(after.receivedQuantity - before.receivedQuantity).toBe(50);
    expect(after.version).toBe(before.version + 1); expect(await receiptMovements(d.id)).toHaveLength(1);
    console.info('Mandatory concurrency verified: 20 requests, 1 success, 19 conflicts, +50 blankets, 1 movement');
  });
  it('returns the original successful receipt to 20 concurrent requests sharing a key', async () => {
    const c = await centre(), d = await create(50, c);
    const results = await Promise.all(Array.from({ length: 20 }, () => post(`${path}/${d.id}/receive`, {}, 'ngo-admin', 'shared-receipt')));
    expect(results.map((r) => r.status)).toEqual(Array(20).fill(200));
    for (const r of results) expect(r.body).toEqual(results[0]!.body);
    expect((await repos.inventory.get(inventoryId(c, 'BLANKET')))!.availableQuantity).toBe(50);
    expect(await receiptMovements(d.id)).toHaveLength(1);
  });
  it('receives different donations concurrently with no lost increments or initialization overwrite', async () => {
    const c = await centre(), donations = await Promise.all(Array.from({ length: 8 }, (_, i) => create(i + 1, c)));
    const results = await Promise.all(donations.map((d) => post(`${path}/${d.id}/receive`)));
    expect(results.map((r) => r.status)).toEqual(Array(8).fill(200));
    const stock = (await repos.inventory.get(inventoryId(c, 'BLANKET')))!;
    expect(stock).toMatchObject({ availableQuantity: 36, receivedQuantity: 36, reservedQuantity: 0, version: 8 });
    expect((await allMovements()).filter((m) => m.centreId === c)).toHaveLength(8);
  });
  it('allows exactly one terminal state in concurrent cancellation versus receipt', async () => {
    const c = await centre(), d = await create(11, c);
    const results = await Promise.all([post(`${path}/${d.id}/receive`), post(`${path}/${d.id}/cancel`, {}, 'donor')]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const saved = (await repos.donations.get(d.id))!, stock = await repos.inventory.get(inventoryId(c, 'BLANKET'));
    expect(stock?.availableQuantity ?? 0).toBe(saved.status === 'RECEIVED' ? 11 : 0);
    expect(await receiptMovements(d.id)).toHaveLength(saved.status === 'RECEIVED' ? 1 : 0);
  });
  it('atomically deduplicates concurrent creation and rejects changed-payload key reuse', async () => {
    const key = randomUUID(), body = { collectionCentreId: 'CC-1', resourceType: 'GLOVES', quantity: 3 };
    const before = await repos.inventory.all();
    const results = await Promise.all(Array.from({ length: 10 }, () => post(path, body, 'donor', key)));
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(201));
    expect(new Set(results.map((r) => r.body.data.id)).size).toBe(1);
    const d = results[0]!.body.data;
    expect((await repos.auditLogs.all()).filter((a) => a.targetId === d.id && a.action === 'DONATION_CREATED')).toHaveLength(1);
    const mismatch = await post(path, { ...body, quantity: 4 }, 'donor', key);
    expect(mismatch.status).toBe(409); expect(mismatch.body.error.code).toBe('IDEMPOTENCY_MISMATCH');
    expect(await repos.inventory.all()).toEqual(before);
    await post(`${path}/${d.id}/receive`, {}, 'ngo-admin', key);
    expect((await post(path, body, 'donor', key)).body).toEqual(results[0]!.body);
  });
  it('scopes idempotency keys to actor and operation', async () => {
    const key = randomUUID(), body = { collectionCentreId: 'CC-1', resourceType: 'SOCKS', quantity: 2 };
    const a = await post(path, body, 'ngo-admin', key), b = await post(path, body, 'donor', key);
    expect(a.status).toBe(201); expect(b.status).toBe(201); expect(a.body.data.id).not.toBe(b.body.data.id);
    expect((await post(`${path}/${b.body.data.id}/receive`, {}, 'ngo-admin', key)).status).toBe(200);
  });
  it('recovers persisted replay through a fresh service instance', async () => {
    const d = await create(), key = randomUUID(), result = await post(`${path}/${d.id}/receive`, {}, 'ngo-admin', key);
    const fresh = new DonationService(config, (tenant) => new DonationRepository(client, table, tenant));
    const replay = await fresh.receive(await auth.authenticate(tokens['ngo-admin']!), d.id, key, 'fresh-process');
    expect(replay.record).toEqual(result.body.data); expect(await receiptMovements(d.id)).toHaveLength(1);
  });
  it('rolls back donation, inventory, movement, audits and idempotency on a failed transaction condition', async () => {
    const d = await create(), beforeStock = await repos.inventory.all(), beforeAudits = await repos.auditLogs.all();
    let prepared: DonationChange | undefined;
    const capture = hooked(async (change) => { prepared = change; throw new Error('capture-only'); });
    await expect(capture.receive(await auth.authenticate(tokens['ngo-admin']!), d.id, 'rollback-key', 'rollback')).rejects.toThrow('capture-only');
    const change = prepared!;
    change.inventoryVersion = change.inventoryVersion! + 1;
    await expect(store.commit(change)).rejects.toBeInstanceOf(DonationTransactionConflict);
    expect((await repos.donations.get(d.id))!.status).toBe('PENDING');
    expect(await repos.inventory.all()).toEqual(beforeStock); expect(await repos.auditLogs.all()).toEqual(beforeAudits);
    expect(await receiptMovements(d.id)).toHaveLength(0); expect(await store.replay(change.idempotency!.id)).toBeUndefined();
  });
  it('checks centre activity inside receipt transaction even after initial validation', async () => {
    const c = await centre(), d = await create(5, c), original = (await repos.collectionCentres.get(c))!;
    let changed = false;
    const racing = hooked(async () => {
      if (!changed) { changed = true; await repos.collectionCentres.replace({ ...original, status: 'INACTIVE' }, original.version); }
    });
    await expect(racing.receive(await auth.authenticate(tokens['ngo-admin']!), d.id, undefined, 'centre-race')).rejects.toMatchObject({ statusCode: 409 });
    expect((await repos.donations.get(d.id))!.status).toBe('PENDING');
    expect(await repos.inventory.get(inventoryId(c, 'BLANKET'))).toBeUndefined(); expect(await receiptMovements(d.id)).toHaveLength(0);
  });
  it.each(['User', 'Organization'] as const)('checks active %s membership at commit and rolls back all writes', async (type) => {
    const d = await create(), id = type === 'User' ? 'USR-ADMIN' : org;
    const original = await store.repo(type).get(id);
    let changed = false;
    const racing = hooked(async () => {
      if (!changed) { changed = true; await client.send(new PutCommand({ TableName: table, Item: toItem(type, { ...original!, status: 'INACTIVE' }) })); }
    });
    const before = await repos.inventory.all();
    try {
      await expect(racing.receive(await auth.authenticate(tokens['ngo-admin']!), d.id, undefined, 'membership-race')).rejects.toMatchObject({ statusCode: 409 });
      expect(await repos.inventory.all()).toEqual(before); expect((await repos.donations.get(d.id))!.status).toBe('PENDING');
      expect(await receiptMovements(d.id)).toHaveLength(0);
    } finally { await client.send(new PutCommand({ TableName: table, Item: toItem(type, original!) })); }
  });
  it('supports legacy PLEDGED records without rewriting their ownership', async () => {
    const d = await create(4), current = (await repos.donations.get(d.id))!;
    const { donorId: _owner, ...legacy } = current;
    await client.send(new PutCommand({ TableName: table, Item: toItem('Donation', { ...legacy, status: 'PLEDGED' }) }));
    expect((await get(`${path}/${d.id}`)).body.data).toMatchObject({ status: 'PENDING', legacyStatus: 'PLEDGED', donorId: null });
    expect((await request(app).get(`${path}/${d.id}`).set('Authorization', bearer('donor'))).status).toBe(404);
    expect((await post(`${path}/${d.id}/receive`)).status).toBe(200); expect(await receiptMovements(d.id)).toHaveLength(1);
  });
  it('rejects frozen inventory and never overwrites archived buckets', async () => {
    for (const archived of [false, true]) {
      const c = await centre(), now = new Date().toISOString(), d = await create(3, c);
      await repos.inventory.create({ id: inventoryId(c, 'BLANKET'), organizationId: org, collectionCentreId: c, resourceType: 'BLANKET', status: 'FROZEN',
        availableQuantity: 8, receivedQuantity: 8, reservedQuantity: 0, inTransitQuantity: 0, distributedQuantity: 0, version: 1, createdAt: now, updatedAt: now, isDemo: true });
      if (archived) await repos.inventory.archive(inventoryId(c, 'BLANKET'), 1);
      expect((await post(`${path}/${d.id}/receive`)).status).toBe(409);
      expect((await repos.donations.get(d.id))!.status).toBe('PENDING'); expect(await receiptMovements(d.id)).toHaveLength(0);
    }
  });
  it('rejects overflowing stock accounting without changing any records', async () => {
    const c = await centre(), d = await create(1, c), now = new Date().toISOString();
    const inventory = { id: inventoryId(c, 'BLANKET'), organizationId: org, collectionCentreId: c, resourceType: 'BLANKET' as const, status: 'ACTIVE' as const,
      availableQuantity: Number.MAX_SAFE_INTEGER, receivedQuantity: Number.MAX_SAFE_INTEGER, reservedQuantity: 0, inTransitQuantity: 0, distributedQuantity: 0,
      version: 1, createdAt: now, updatedAt: now, isDemo: true };
    await repos.inventory.create(inventory);
    expect((await post(`${path}/${d.id}/receive`)).body.error.code).toBe('QUANTITY_OVERFLOW');
    expect(await repos.inventory.get(inventory.id)).toEqual(inventory); expect(await receiptMovements(d.id)).toHaveLength(0);
    // Isolate the artificial overflow fixture from later organization-wide summary checks.
    await repos.inventory.archive(inventory.id, 1);
  });
  it('filters and paginates donations, stock, low stock and movement history without cross-scope cursors', async () => {
    for (const endpoint of [path, inventoryPath, `${inventoryPath}/low-stock`, `${inventoryPath}/transactions`]) {
      let cursor: string | null = null; const ids: string[] = [];
      do {
        const response: Response = await request(app).get(endpoint).query({ limit: 2, ...(cursor ? { cursor } : {}) }).set('Authorization', bearer());
        expect(response.status).toBe(200);
        ids.push(...response.body.data.items.map((i: { id?: string; movementId?: string }) => i.id ?? i.movementId!));
        cursor = response.body.data.nextCursor; expect(ids.length).toBeLessThan(200);
      } while (cursor);
      expect(new Set(ids).size).toBe(ids.length); expect(ids.length).toBeGreaterThan(0);
    }
    const filtered = await get(`${path}?status=RECEIVED&collectionCentreId=CC-1&resourceType=BLANKET&from=2026-01-01T00:00:00Z&to=2027-01-01T00:00:00Z&limit=100`);
    expect(filtered.body.data.items.every((d: { status: string; resourceType: string; collectionCentreId: string }) => d.status === 'RECEIVED' && d.resourceType === 'BLANKET' && d.collectionCentreId === 'CC-1')).toBe(true);
    const zero = await get(`${inventoryPath}?availability=OUT_OF_STOCK&lowStock=true&limit=100`);
    expect(zero.body.data.items.length).toBeGreaterThan(0);
    expect(zero.body.data.items.every((i: { availableQuantity: number }) => i.availableQuantity === 0)).toBe(true);
    const all = await repos.inventory.all(), summary = await get(`${inventoryPath}/summary?limit=1`);
    expect(summary.body.data.totals.availableQuantity).toBe(all.reduce((sum, i) => sum + i.availableQuantity, 0));
  });
  it('enforces cross-organization isolation across donations, inventory, movements and idempotency', async () => {
    const foreign = createRepositories(client, table, 'FOREIGN-ORG'), d = (await repos.donations.all())[0]!;
    await foreign.donations.create({ ...d, id: 'FOREIGN-DONATION', organizationId: 'FOREIGN-ORG', version: 1, createdAt: d.createdAt, updatedAt: d.createdAt });
    expect((await get(`${path}/FOREIGN-DONATION`)).status).toBe(404);
    expect((await post(`${path}/FOREIGN-DONATION/receive`)).status).toBe(404);
    expect(await new DonationRepository(client, table, 'FOREIGN-ORG').movements(100)).toEqual({ items: [] });
    const originalActor = await auth.authenticate(tokens['ngo-admin']!);
    const scoped = { ...originalActor, organizationId: 'FOREIGN-ORG' };
    expect((await service.list(scoped, { limit: 100 })).items).toHaveLength(1);
    expect((await service.inventory(scoped, { limit: 100 })).items).toEqual([]);
  });
  it.each(['donor', 'shelter-manager', 'volunteer'])('denies %s receipt and inventory access', async (role) => {
    const d = await create();
    expect((await post(`${path}/${d.id}/receive`, {}, role)).status).toBe(403);
    expect((await request(app).get(inventoryPath).set('Authorization', bearer(role))).status).toBe(403);
    expect((await post(`${inventoryPath}/CC-1_BLANKET`, { availableQuantity: 5000 }, role)).status).toBe(role === 'donor' || role === 'shelter-manager' || role === 'volunteer' ? 403 : 404);
  });
  it('retains conservation for every non-archived inventory bucket', async () => {
    for (const i of await repos.inventory.all()) {
      expect(i.availableQuantity).toBeGreaterThanOrEqual(0);
      expect(i.receivedQuantity).toBe(i.availableQuantity + i.reservedQuantity + i.inTransitQuantity + i.distributedQuantity);
    }
  });
  it.each([{ quantity: 0 }, { quantity: -1 }, { quantity: 1.5 }, { quantity: 1_000_001 }, { resourceType: 'FOOD' },
    { organizationId: 'FOREIGN-ORG' }, { donorId: 'USR-ADMIN' }, { receivedBy: 'USR-ADMIN' }])('rejects invalid authenticated creation %j', async (invalid) => {
    const before = await repos.inventory.all();
    const result = await post(path, { collectionCentreId: 'CC-1', resourceType: 'BLANKET', quantity: 5, ...invalid }, 'donor');
    expect(result.status).toBe(400); expect(await repos.inventory.all()).toEqual(before);
  });
  it('prevents donors from reading or cancelling a different registered donor donation', async () => {
    const donor = (await repos.users.get('USR-DONOR'))!;
    await repos.users.create({ ...donor, id: 'USR-PEER', name: 'Fictional Peer Donor' });
    const response = await post(path, { collectionCentreId: 'CC-1', resourceType: 'BLANKET', quantity: 5, donorId: 'USR-PEER' });
    expect(response.status).toBe(201);
    const id = response.body.data.id;
    expect((await request(app).get(`${path}/${id}`).set('Authorization', bearer('donor'))).status).toBe(404);
    expect((await post(`${path}/${id}/cancel`, {}, 'donor')).status).toBe(404);
    expect((await repos.donations.get(id))!.status).toBe('PENDING');
  });
  it('uses independent persistent idempotency records for the same actor and key in different organizations', async () => {
    const foreign = createRepositories(client, table, 'KEY-SCOPE-ORG');
    const organization = (await repos.organizations.get(org))!, user = (await repos.users.get('USR-ADMIN'))!, c = (await repos.collectionCentres.get('CC-1'))!;
    await foreign.organizations.create({ ...organization, id: 'KEY-SCOPE-ORG', organizationId: 'KEY-SCOPE-ORG' });
    await foreign.users.create({ ...user, organizationId: 'KEY-SCOPE-ORG' });
    await foreign.collectionCentres.create({ ...c, organizationId: 'KEY-SCOPE-ORG' });
    const actor = await auth.authenticate(tokens['ngo-admin']!), key = randomUUID(), body = { collectionCentreId: 'CC-1', resourceType: 'BLANKET' as const, quantity: 1 };
    const first = await service.create(actor, body, key, 'org-scope');
    const second = await service.create({ ...actor, organizationId: 'KEY-SCOPE-ORG' }, body, key, 'org-scope');
    expect(first.record.id).not.toBe(second.record.id);
    expect((await service.create({ ...actor, organizationId: 'KEY-SCOPE-ORG' }, body, key, 'org-scope-replay')).record).toEqual(second.record);
  });
});
