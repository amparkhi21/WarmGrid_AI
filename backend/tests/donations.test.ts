import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { donationFixture, donationBody } from './helpers/donations';
import { authHeader } from './helpers/management';
import { createDonationSchema, donationQuerySchema, idempotencyKeySchema, inventoryQuerySchema, movementQuerySchema } from '../src/validators/donations';
import { inventoryMovementSchema } from '../src/models/inventory-movement';
import { loadEnvironment } from '../src/config/env';
import { requestFingerprint } from '../src/services/donation-service';
import { DEMO_ORGANIZATION_ID as org } from '../src/database/demo-data';

const path = '/api/v1/donations', stockPath = '/api/v1/inventory';
const admin = () => authHeader(), donor = () => authHeader('cognito-donor');
describe('donation validation and configuration', () => {
  it.each([0, -1, 0.5, 1_000_001, Number.MAX_SAFE_INTEGER + 1, '50', null])('rejects quantity %s', (quantity) => {
    expect(createDonationSchema.safeParse(donationBody({ quantity })).success).toBe(false);
  });
  it.each([{ resourceType: 'FOOD' }, { collectionCentreId: '../CC' }, { notes: 'x'.repeat(2001) },
    { organizationId: 'OTHER' }, { status: 'RECEIVED' }, { receivedAt: new Date().toISOString() }, { donor: 'Impersonated' },
    { receivedBy: 'USR-ADMIN' }, { version: 4 }, { isDemo: true }, { id: 'CLIENT' }])('rejects unsupported or privileged fields %j', (fields) => {
    expect(createDonationSchema.safeParse(donationBody(fields)).success).toBe(false);
  });
  it.each(['', 'a b', 'x'.repeat(129), 'a,b', '\r\n'])('rejects invalid idempotency key %j', (key) => expect(idempotencyKeySchema.safeParse(key).success).toBe(false));
  it.each([{ limit: 0 }, { limit: 101 }, { status: 'INVALID' }, { donorId: 'OTHER' }, { from: 'today' },
    { from: '2026-12-19T00:00:00Z', to: '2026-12-01T00:00:00Z' }])('rejects invalid donation query %j', (q) => expect(donationQuerySchema.safeParse(q).success).toBe(false));
  it.each([{ availability: 'maybe' }, { lowStock: 'yes' }, { organizationId: 'OTHER' }])('rejects invalid inventory query %j', (q) => expect(inventoryQuerySchema.safeParse(q).success).toBe(false));
  it('validates movement categories and date ranges', () => {
    expect(movementQuerySchema.safeParse({ movementType: 'ADJUSTMENT' }).success).toBe(true);
    expect(movementQuerySchema.safeParse({ movementType: 'BOGUS' }).success).toBe(false);
    expect(inventoryMovementSchema.safeParse({}).success).toBe(false);
  });
  it('fingerprints equivalent normalized requests consistently', () => {
    expect(requestFingerprint({ b: 2, a: { d: 4, c: 3 } })).toBe(requestFingerprint({ a: { c: 3, d: 4 }, b: 2 }));
    expect(requestFingerprint({ quantity: 1 })).not.toBe(requestFingerprint({ quantity: 2 }));
  });
  it.each([{ INVENTORY_LOW_STOCK_DEFAULT: '-1' }, { INVENTORY_LOW_STOCK_OVERRIDES: '{bad' },
    { INVENTORY_LOW_STOCK_OVERRIDES: '{"FOOD":10}' }, { INVENTORY_LOW_STOCK_OVERRIDES: '{"BLANKET":-1}' }])('rejects invalid thresholds %j', (env) => expect(() => loadEnvironment(env)).toThrow());
});
describe('authenticated donation and inventory HTTP APIs', () => {
  it('creates an owned pending donation without changing inventory and returns compatible fields', async () => {
    const f = donationFixture(), before = f.all(org, 'Inventory');
    const response = await request(f.app).post(path).set('Authorization', donor()).set('X-Request-ID', 'donation-create-test').send(donationBody({ notes: '  Winter blankets  ' }));
    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({ donorId: 'USR-DONOR', donor: 'Demo Donor', quantity: 50, centre: 'Demo Collection Centre 1', status: 'PENDING', notes: 'Winter blankets', version: 1, receivedAt: null });
    expect(f.all(org, 'Inventory')).toEqual(before);
    expect(f.all(org, 'AuditLog').find((a) => a.action === 'DONATION_CREATED')).toMatchObject({ actorUserId: 'USR-DONOR', correlationId: 'donation-create-test' });
    expect((await request(f.app).get(`${path}/${response.body.data.id}`).set('Authorization', donor())).body.data).toEqual(response.body.data);
  });
  it('persists exact create replay even after receipt and rejects a changed payload', async () => {
    const f = donationFixture();
    const first = await request(f.app).post(path).set('Authorization', donor()).set('Idempotency-Key', 'create-key').send(donationBody());
    await request(f.app).post(`${path}/${first.body.data.id}/receive`).set('Authorization', admin()).send({});
    const replay = await request(f.app).post(path).set('Authorization', donor()).set('Idempotency-Key', 'create-key').send(donationBody());
    expect(replay.status).toBe(201); expect(replay.body).toEqual(first.body);
    const mismatch = await request(f.app).post(path).set('Authorization', donor()).set('Idempotency-Key', 'create-key').send(donationBody({ quantity: 51 }));
    expect(mismatch.status).toBe(409); expect(mismatch.body.error.code).toBe('IDEMPOTENCY_MISMATCH');
  });
  it('receives once with two audits, a movement and conserved inventory', async () => {
    const f = donationFixture(), before = f.get('Inventory', 'CC-1_BLANKET')!;
    const created = await request(f.app).post(path).set('Authorization', donor()).send(donationBody());
    const url = `${path}/${created.body.data.id}/receive`;
    const first = await request(f.app).post(url).set('Authorization', admin()).set('Idempotency-Key', 'receive-key').send({});
    expect(first.status).toBe(200); expect(first.body.data).toMatchObject({ status: 'RECEIVED', receivedBy: 'USR-ADMIN', version: 2 });
    const replay = await request(f.app).post(url).set('Authorization', admin()).set('Idempotency-Key', 'receive-key').send({});
    expect(replay.body).toEqual(first.body);
    expect((await request(f.app).post(url).set('Authorization', admin()).set('Idempotency-Key', 'different').send({})).status).toBe(409);
    const stock = f.get('Inventory', 'CC-1_BLANKET')!;
    expect(stock.availableQuantity).toBe(before.availableQuantity + 50); expect(stock.receivedQuantity).toBe(before.receivedQuantity + 50);
    expect(stock.receivedQuantity).toBe(stock.availableQuantity + stock.reservedQuantity + stock.inTransitQuantity + stock.distributedQuantity);
    expect(f.movements).toHaveLength(1);
    expect(f.all(org, 'AuditLog').filter((a) => a.action === 'DONATION_RECEIVED' || a.action === 'INVENTORY_INCREASED')).toHaveLength(2);
  });
  it('cancels own pending donations and rejects every terminal transition', async () => {
    const f = donationFixture(), before = f.all(org, 'Inventory');
    const created = await request(f.app).post(path).set('Authorization', donor()).send(donationBody());
    const url = `${path}/${created.body.data.id}`;
    expect((await request(f.app).post(`${url}/cancel`).set('Authorization', donor()).send({})).body.data.status).toBe('CANCELLED');
    for (const action of ['receive', 'cancel']) expect((await request(f.app).post(`${url}/${action}`).set('Authorization', admin()).send({})).status).toBe(409);
    expect(f.all(org, 'Inventory')).toEqual(before);
    expect(f.all(org, 'AuditLog').some((a) => a.action === 'DONATION_CANCELLED')).toBe(true);
    expect((await request(f.app).post(`${path}/DN-1/cancel`).set('Authorization', admin()).send({})).status).toBe(409);
  });
  it.each(['cognito-manager', 'cognito-volunteer'])('denies %s donation APIs and inventory reads', async (sub) => {
    const f = donationFixture();
    for (const url of [path, stockPath, `${stockPath}/summary`, `${stockPath}/transactions`, `${stockPath}/low-stock`]) expect((await request(f.app).get(url).set('Authorization', authHeader(sub))).status).toBe(403);
    expect((await request(f.app).post(path).set('Authorization', authHeader(sub)).send(donationBody())).status).toBe(403);
  });
  it('protects donor ownership, impersonation and inventory access', async () => {
    const f = donationFixture();
    for (const action of ['receive', 'cancel']) expect((await request(f.app).post(`${path}/DN-1/${action}`).set('Authorization', donor()).send({})).status).toBe(action === 'receive' ? 403 : 404);
    expect((await request(f.app).get(`${path}/DN-1`).set('Authorization', donor())).status).toBe(404);
    expect((await request(f.app).get(path).set('Authorization', donor())).body.data.items).toEqual([]);
    expect((await request(f.app).get(stockPath).set('Authorization', donor())).status).toBe(403);
    expect((await request(f.app).post(path).set('Authorization', donor()).send(donationBody({ donorId: 'USR-DONOR' }))).status).toBe(400);
    expect((await request(f.app).post(`${stockPath}/CC-1_BLANKET`).set('Authorization', admin()).send({ availableQuantity: 10000 })).status).toBe(404);
  });
  it('requires authentication and validates headers, action payloads and identifiers', async () => {
    const f = donationFixture();
    expect((await request(f.app).get(path)).status).toBe(401);
    expect((await request(f.app).post(path).set('Authorization', admin()).set('Idempotency-Key', 'bad key').send(donationBody())).status).toBe(400);
    expect((await request(f.app).post(`${path}/DN-1/receive`).set('Authorization', admin()).send({ status: 'RECEIVED' })).status).toBe(400);
    expect((await request(f.app).get(`${path}/bad.id`).set('Authorization', admin())).status).toBe(400);
  });
  it('supports admin registration for verified donors only', async () => {
    const f = donationFixture();
    expect((await request(f.app).post(path).set('Authorization', admin()).send(donationBody({ donorId: 'USR-DONOR' }))).body.data.donorId).toBe('USR-DONOR');
    for (const donorId of ['MISSING', 'USR-ADMIN', 'USR-V1']) expect((await request(f.app).post(path).set('Authorization', admin()).send(donationBody({ donorId }))).status).toBe(400);
  });
  it('rejects inactive centres at creation and receipt, while permitting cancellation', async () => {
    const f = donationFixture();
    const created = await request(f.app).post(path).set('Authorization', donor()).send(donationBody());
    f.set('CollectionCentre', { ...f.get('CollectionCentre', 'CC-1')!, status: 'INACTIVE' });
    expect((await request(f.app).post(path).set('Authorization', donor()).send(donationBody())).status).toBe(409);
    expect((await request(f.app).post(`${path}/${created.body.data.id}/receive`).set('Authorization', admin()).send({})).status).toBe(409);
    expect((await request(f.app).post(`${path}/${created.body.data.id}/cancel`).set('Authorization', donor()).send({})).status).toBe(200);
  });
  it('offers donors a minimal active centre projection', async () => {
    const f = donationFixture(); f.set('CollectionCentre', { ...f.get('CollectionCentre', 'CC-2')!, status: 'INACTIVE' });
    const result = await request(f.app).get('/api/v1/collection-centres/eligible').set('Authorization', donor());
    expect(result.status).toBe(200); expect(result.body.data.items.map((c: { id: string }) => c.id)).toEqual(['CC-1', 'CC-3']);
    for (const c of result.body.data.items) { expect(c.organizationId).toBeUndefined(); expect(c.inventorySummary).toBeUndefined(); expect(c.version).toBeUndefined(); }
    expect((await request(f.app).get('/api/v1/collection-centres').set('Authorization', donor())).status).toBe(403);
  });
  it('summarizes all inventory pages and applies configurable available-stock thresholds', async () => {
    const f = donationFixture({ INVENTORY_LOW_STOCK_DEFAULT: '0', INVENTORY_LOW_STOCK_OVERRIDES: '{"BLANKET":1000,"CC-1:BLANKET":5}' });
    const summary = await request(f.app).get(`${stockPath}/summary?limit=1`).set('Authorization', admin());
    expect(summary.body.data).toMatchObject({ recordCount: 18, totals: { totalReceivedQuantity: 1270, availableQuantity: 1060, reservedQuantity: 80, inTransitQuantity: 60, distributedQuantity: 70 } });
    const low = await request(f.app).get(`${stockPath}/low-stock?resourceType=BLANKET`).set('Authorization', admin());
    expect(low.body.data.items.map((i: { collectionCentreId: string }) => i.collectionCentreId)).toEqual(['CC-2', 'CC-3']);
    const zero = await request(f.app).get(`${stockPath}?availability=OUT_OF_STOCK&lowStock=true`).set('Authorization', admin());
    expect(zero.body.data.items.length).toBeGreaterThan(0);
    expect(zero.body.data.items.every((i: { availableQuantity: number }) => i.availableQuantity === 0)).toBe(true);
  });
  it('scopes cursors to actor, filters and endpoint and rejects malformed cursors', async () => {
    const f = donationFixture(); const first = await request(f.app).get(`${path}?limit=1`).set('Authorization', admin());
    expect(first.body.data.nextCursor).toBeTypeOf('string');
    const c = first.body.data.nextCursor;
    expect((await request(f.app).get(path).query({ limit: 1, cursor: c }).set('Authorization', admin())).status).toBe(200);
    for (const [url, token, query] of [[path, donor(), { limit: 1, cursor: c }], [path, admin(), { limit: 1, cursor: c, status: 'PENDING' }], [stockPath, admin(), { limit: 1, cursor: c }], [path, admin(), { cursor: 'garbage' }]] as const) expect((await request(f.app).get(url).query(query).set('Authorization', token)).status).toBe(400);
  });
  it('does not expose cross-organization donations or centre references', async () => {
    const f = donationFixture();
    f.set('Donation', { ...f.get('Donation', 'DN-1')!, id: 'FOREIGN', organizationId: 'OTHER' });
    f.set('CollectionCentre', { ...f.get('CollectionCentre', 'CC-1')!, id: 'FOREIGN-CENTRE', organizationId: 'OTHER' });
    expect((await request(f.app).get(`${path}/FOREIGN`).set('Authorization', admin())).status).toBe(404);
    expect((await request(f.app).post(path).set('Authorization', donor()).send(donationBody({ collectionCentreId: 'FOREIGN-CENTRE' }))).status).toBe(404);
  });
  it('sanitizes database failures without leaking credentials or internal errors', async () => {
    const f = donationFixture();
    f.commit.mockRejectedValueOnce(new Error('DynamoDB secret-token internal table details'));
    const response = await request(f.app).post(path).set('Authorization', donor()).send(donationBody());
    expect(response.status).toBe(500); expect(response.body.error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(JSON.stringify(response.body)).not.toMatch(/DynamoDB|secret-token|table details/);
  });
  it('uses inclusive date boundaries regardless of timestamp fractional precision', async () => {
    const f = donationFixture();
    const result = await request(f.app).get(path).query({ from: '2026-12-01T00:00:00Z', to: '2026-12-01T00:00:00Z' }).set('Authorization', admin());
    expect(result.status).toBe(200); expect(result.body.data.items).toHaveLength(10);
    expect(donationQuerySchema.safeParse({ from: '2026-12-01T00:00:00Z', to: '2026-12-01T00:00:00.000Z' }).success).toBe(true);
  });
});
